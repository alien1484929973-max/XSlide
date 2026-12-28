import { statSync } from 'node:fs'
import { join } from 'node:path'

// Resolve settings at the point of use. Leave the process environment untouched.
export const envValue = (name, env = process.env) => env[`XSLIDE_${name}`] ?? env[`PPTIST_${name}`]

// A new file setting must also override a legacy inline value, and vice versa.
export const envSource = (name, env = process.env) => {
  const current = `XSLIDE_${name}`
  const key = env[current] !== undefined || env[`${current}_FILE`] !== undefined ? current : `PPTIST_${name}`
  return { value: env[key], file: env[`${key}_FILE`] }
}

export const cloudConfigPath = (name, root = '/etc') => {
  const current = join(root, 'xslide-cloud', name)
  if (statSync(current, { throwIfNoEntry: false })) return current
  const previous = join(root, 'pptist-cloud', name)
  return statSync(previous, { throwIfNoEntry: false }) ? previous : current
}
