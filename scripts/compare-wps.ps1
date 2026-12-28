#Requires -Version 7.0
[CmdletBinding()]
param(
  [Parameter(Mandatory,Position=0)][string]$Candidate,
  [Parameter(Mandatory,Position=1)][string]$Original,
  [ValidateRange(320,4096)][int]$Width = 1280,
  [ValidateRange(0,254)][int]$Threshold = 8
)
$ErrorActionPreference = 'Stop'
$paths = @($Original,$Candidate) | ForEach-Object {
  $item = Get-Item -LiteralPath $_
  if ($item.Extension -ine '.pptx') { throw 'Use a PPTX test file only.' }
  $item.FullName
}
$before = @($paths | ForEach-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash })
$outputRoot = Join-Path (Split-Path -Parent $PSScriptRoot) '.build'
$folder = Join-Path $outputRoot ('wps-check-' + [Guid]::NewGuid().ToString('N').Substring(0,12))
if (Get-Process -Name wpp,POWERPNT -ErrorAction SilentlyContinue) { throw 'Presentation app currently open, skipping WPS check.' }

function Get-TextDigest([string]$Text) {
  if (-not $Text) {return ''}
  $bytes = [Text.Encoding]::UTF8.GetBytes($Text.Replace("$CR$LF","$LF").Replace("$CR","$LF"))
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}

function Get-WpsShape($Shape) {
  $type = [int]$Shape.Type
  $record = [ordered]@{
    type = $type
    bounds = @($Shape.Left,$Shape.Top,$Shape.Width,$Shape.Height,$Shape.Rotation | ForEach-Object { [Math]::Round([double]$_,3) })
  }
  if ($type -eq 6) {
    $grouped = $Shape.GroupItems
    $record.items = @(for ($j=1; $j -le $grouped.Count; $j++) {Get-WpsShape $grouped.Item($j)})
  }
  elseif ($type -eq 19) {
    $table = $Shape.Table
    $record.rows = $table.Rows.Count
    $record.cols = $table.Columns.Count
    $record.cellText = @(for ($r=1; $r -le $record.rows; $r++) {
      for ($c=1; $c -le $record.cols; $c++) {
        Get-TextDigest $table.Cell($r,$c).Shape.TextFrame.TextRange.Text
      }
    })
  }
  elseif ($Shape.HasTextFrame -and $Shape.TextFrame.HasText) {
    $record.text = Get-TextDigest $Shape.TextFrame.TextRange.Text
  }
  [pscustomobject]$record
}

function Get-WpsSequence($Sequence) {
  for ($i=1; $i -le $Sequence.Count; $i++) {
    $effect = $Sequence.Item($i)
    [pscustomobject]@{
      effect = [int]$effect.EffectType
      exit = [bool]$effect.Exit
      trigger = [int]$effect.Timing.TriggerType
      duration = [Math]::Round([double]$effect.Timing.Duration,3)
      delay = [Math]::Round([double]$effect.Timing.TriggerDelayTime,3)
      target = [int]$effect.Shape.Id
    }
  }
}

function Export-WpsSlideSet($App,[string]$Source,[string]$Label) {
  $deck = $null
  try {
    if ($App.Presentations.Count -ne 0) { throw 'WPS session already in use.' }
    $deck = $App.Presentations.Open($Source,-1,0,0)
    if (-not $deck.ReadOnly) {throw 'Read-only mode was not enabled.'}
    $w = [double]$deck.PageSetup.SlideWidth
    $h = [double]$deck.PageSetup.SlideHeight
    if ($Label -eq 'source') {
      $script:Height = [int][Math]::Round($Width*$h/$w)
      if ($script:Height -lt 1 -or $script:Height -gt 8192) { throw 'Choose a smaller export width.' }
    }
    $pages = @(for ($s=1; $s -le $deck.Slides.Count; $s++) {
      $slide = $deck.Slides.Item($s)
      $target = Join-Path $folder "$Label-$s.png"
      $null = $slide.Export($target,'PNG',$Width,$script:Height)
      $shapeList = $slide.Shapes
      $noteShapes = $slide.NotesPage.Shapes
      $speaker = @(for ($j=1; $j -le $noteShapes.Count; $j++) {
        $ph = $noteShapes.Item($j)
        if ($ph.Type -eq 14 -and $ph.PlaceholderFormat.Type -eq 2 -and $ph.HasTextFrame) {
          [string]$ph.TextFrame.TextRange.Text
        }
      }) -join "$LF"
      $sequence = $slide.TimeLine
      $interactive = $sequence.InteractiveSequences
      [pscustomobject]@{
        page = $s
        hidden = [bool]$slide.SlideShowTransition.Hidden
        transition = [int]$slide.SlideShowTransition.EntryEffect
        notesDigest = Get-TextDigest $speaker
        notesLength = $speaker.Length
        shapes = @(for ($j=1; $j -le $shapeList.Count; $j++) {Get-WpsShape $shapeList.Item($j)})
        main = @(Get-WpsSequence $sequence.MainSequence)
        interactions = @(for ($j=1; $j -le $interactive.Count; $j++) {
          [pscustomobject]@{effects = @(Get-WpsSequence $interactive.Item($j))}
        })
      }
    })
    [pscustomobject]@{widthPt = $w; heightPt = $h; pages = $pages}
  } finally {
    if ($null -ne $deck) { $deck.Close() }
  }
}

$null = New-Item -ItemType Directory -Path $folder -Force
$CR = [char]13
$LF = [char]10
$owned = $false
$app = $null
try {
  $app = New-Object -ComObject KWPP.Application
  if ($app.Presentations.Count -ne 0) {throw 'WPS has another document open.'}
  $owned = $true
  $source = Export-WpsSlideSet $app $paths[0] 'source'
  $candidateDeck = Export-WpsSlideSet $app $paths[1] 'candidate'
} finally {
  if ($owned -and $app.Presentations.Count -eq 0) { $app.Quit() }
}
for ($i=0; $i -lt 2; $i++) {
  if ((Get-FileHash -LiteralPath $paths[$i] -Algorithm SHA256).Hash -ne $before[$i]) {throw 'Input file changed during check.'}
}
if (-not ('XSlideWpsPixels' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
public static class XSlideWpsPixels {
  public static long[] Analyze(byte[] a, byte[] b, int threshold) {
    if (a.Length != b.Length) throw new ArgumentException("Size differs");
    long changed = 0, above = 0, absolute = 0;
    for (int i=0; i<a.Length; i+=4) {
      int max = 0;
      for (int j=0; j<3; ++j) {
        int first = (a[i+j]*a[i+3]+255*(255-a[i+3])+127)/255;
        int second = (b[i+j]*b[i+3]+255*(255-b[i+3])+127)/255;
        int diff = Math.Abs(first-second);
        max = Math.Max(max,diff);
        absolute += diff;
        a[i+j] = (byte)Math.Min(255,diff*4);
      }
      a[i+3] = 255;
      if (max>0) ++changed;
      if (max>threshold) ++above;
    }
    return new long[] {changed,above,absolute};
  }
}
'@
}
$rect = [Drawing.Rectangle]::new(0,0,$Width,$script:Height)
$fmt = [Drawing.Imaging.PixelFormat]::Format32bppArgb
function Get-PixelBuffer([string]$Path) {
  $img = [Drawing.Bitmap]::new($Path)
  try {
    if ($img.Width -ne $Width -or $img.Height -ne $script:Height) {throw "Unexpected image dimensions at $Path"}
    $data = $img.LockBits($rect,[Drawing.Imaging.ImageLockMode]::ReadOnly,$fmt)
    try {
      if ($data.Stride -ne $Width*4) { throw 'Unexpected bitmap stride.' }
      $bytes = [byte[]]::new($data.Stride*$img.Height)
      [Runtime.InteropServices.Marshal]::Copy($data.Scan0,$bytes,0,$bytes.Length)
      return ,$bytes
    } finally { $img.UnlockBits($data) }
  } finally { $img.Dispose() }
}
function Write-PixelBuffer([byte[]]$Bytes,[string]$Path) {
  $img = [Drawing.Bitmap]::new($Width,$script:Height,$fmt)
  try {
    $data = $img.LockBits($rect,[Drawing.Imaging.ImageLockMode]::WriteOnly,$fmt)
    try { [Runtime.InteropServices.Marshal]::Copy($Bytes,0,$data.Scan0,$Bytes.Length) }
    finally { $img.UnlockBits($data) }
    $img.Save($Path,[Drawing.Imaging.ImageFormat]::Png)
  } finally { $img.Dispose() }
}
function Test-WpsMatch($A,$B) {
  (ConvertTo-Json -InputObject $A -Compress -Depth 24) -ceq (ConvertTo-Json -InputObject $B -Compress -Depth 24)
}
$sourceCount = $source.pages.Count
$destCount = $candidateDeck.pages.Count
$common = [Math]::Min($sourceCount,$destCount)
$total = $Width*$script:Height
$results = @(for ($s=1; $s -le $common; $s++) {
  $a = Get-PixelBuffer (Join-Path $folder "source-$s.png")
  $b = Get-PixelBuffer (Join-Path $folder "candidate-$s.png")
  $counts = [XSlideWpsPixels]::Analyze($a,$b,$Threshold)
  if ($counts[0]) { Write-PixelBuffer $a (Join-Path $folder "diff-$s.png") }
  $p1 = $source.pages[$s-1]
  $p2 = $candidateDeck.pages[$s-1]
  $mismatch = @(foreach ($key in @('shapes','hidden','notesDigest','main','interactions','transition')) {
    if (-not (Test-WpsMatch $p1.$key $p2.$key)) { $key }
  })
  [pscustomobject]@{
    page = $s
    changed = $counts[0]
    aboveThreshold = $counts[1]
    changedPct = [Math]::Round(100*$counts[0]/$total,5)
    abovePct = [Math]::Round(100*$counts[1]/$total,5)
    meanAbsRgb = [Math]::Round($counts[2]/(3*$total),5)
    shapeTypes = ((@($p1.shapes|ForEach-Object {$_.type}) -join ',') + ' -> ' + (@($p2.shapes|ForEach-Object {$_.type}) -join ','))
    triggers = ((@($p1.main|ForEach-Object {$_.trigger}) -join ',') + ' -> ' + (@($p2.main|ForEach-Object {$_.trigger}) -join ','))
    notesLength = "$($p1.notesLength) -> $($p2.notesLength)"
    mismatch = $mismatch -join ','
  }
})
$summary = [pscustomobject]@{
  originalSha256 = $before[0]
  candidateSha256 = $before[1]
  source = $source
  candidate = $candidateDeck
  pageCountMatches = $sourceCount -eq $destCount
  pageSizeMatches = $source.widthPt -eq $candidateDeck.widthPt -and $source.heightPt -eq $candidateDeck.heightPt
  pixelsPerPage = $total
  width = $Width
  height = $script:Height
  threshold = $Threshold
  comparedPages = $common
  changedPixels = ($results | Measure-Object changed -Sum).Sum
  mismatchingStructurePages = @($results | Where-Object mismatch | ForEach-Object {$_.page})
  mismatchingRenderPages = @($results | Where-Object changed | ForEach-Object {$_.page})
  results = $results
}
$summary|ConvertTo-Json -Depth 32|Set-Content -Encoding UTF8 -LiteralPath (Join-Path $folder 'report.json')
Write-Output "Output $folder"
Write-Output "Source $sourceCount slides, candidate $destCount slides. Page size matches $($summary.pageSizeMatches). Compared by index at $($Width)x$($script:Height), RGB threshold $Threshold. Changed pixels $($summary.changedPixels) / $($common*$total)."
$results | Format-Table -AutoSize | Out-String -Width 260 | Write-Output
