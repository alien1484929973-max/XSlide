import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { validateLocalImages } from './local-images.mjs'

export const localError = (code, status = 400) => Object.assign(new Error(code), { status })
const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const clone = value => JSON.parse(JSON.stringify(value))
const titleOf = value => String(value || '').trim().slice(0, 200) || '未命名演示文稿'

export const atomicWriteJson = async (path, value) => {
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flush: true })
  await rename(temporary, path)
}

const assertContent = content => {
  if (!content || typeof content !== 'object' || !Array.isArray(content.slides)
    || !content.slides.length || content.slides.length > 1000
    || !Number.isFinite(content.width) || content.width <= 0
    || !Number.isFinite(content.height) || content.height <= 0
    || !content.theme || !content.slides.every(slide => slide && typeof slide.id === 'string' && Array.isArray(slide.elements))) {
    throw localError('invalid_presentation')
  }
}

export const summaryOf = document => ({
  id: document.id,
  title: document.title,
  slideCount: document.content.slides.length,
  revision: document.revision,
  createdAt: document.createdAt,
  updatedAt: document.updatedAt,
})

// Each document has its own file. All read/compare/write mutations share one queue,
// preserving revision checks even when two tabs save at the same time.
export const createLocalDocumentStore = async directory => {
  await mkdir(directory, { recursive: true })
  let writing = Promise.resolve()
  const mutate = callback => {
    const next = writing.then(callback)
    writing = next.catch(() => undefined)
    return next
  }
  const pathFor = id => {
    if (!validId(id)) throw localError('not_found', 404)
    return join(directory, `${id}.json`)
  }
  const read = async id => {
    let document
    try {
      document = JSON.parse(await readFile(pathFor(id), 'utf8'))
    }
    catch (error) {
      if (error.code === 'ENOENT') throw localError('not_found', 404)
      throw error
    }
    if (document.deletedAt) throw localError('not_found', 404)
    return document
  }
  const create = async (title, content) => {
    assertContent(content)
    await validateLocalImages(content)
    const timestamp = new Date().toISOString()
    const document = { id: randomUUID(), title: titleOf(title), content: clone(content), revision: 1, createdAt: timestamp, updatedAt: timestamp }
    document.content.title = document.title
    await atomicWriteJson(pathFor(document.id), document)
    return document
  }
  return {
    async list() {
      await writing
      const files = await readdir(directory)
      const documents = []
      for (const file of files) {
        if (!file.endsWith('.json') || !validId(file.slice(0, -5))) continue
        try {
          documents.push(summaryOf(await read(file.slice(0, -5))))
        }
        catch (error) {
          if (error.status !== 404) throw error
        }
      }
      return documents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },
    async get(id) {
      await writing
      return read(id)
    },
    create(title, content) {
      return mutate(() => create(title, content))
    },
    save(id, title, content, revision) {
      return mutate(async () => {
        assertContent(content)
        const previous = await read(id)
        if (previous.revision !== revision) throw localError('version_conflict', 409)
        await validateLocalImages(content, previous.content)
        const document = { ...previous, title: titleOf(title), content: clone(content), revision: revision + 1, updatedAt: new Date().toISOString() }
        document.content.title = document.title
        await atomicWriteJson(pathFor(id), document)
        return document
      })
    },
    rename(id, title, revision) {
      return mutate(async () => {
        const document = await read(id)
        if (document.revision !== revision) throw localError('version_conflict', 409)
        document.title = titleOf(title)
        document.content.title = document.title
        document.revision++
        document.updatedAt = new Date().toISOString()
        await atomicWriteJson(pathFor(id), document)
        return document
      })
    },
    duplicate(id) {
      return mutate(async () => {
        const document = await read(id)
        return create(`${document.title} 副本`, document.content)
      })
    },
    remove(id) {
      return mutate(async () => {
        const document = await read(id)
        await atomicWriteJson(pathFor(id), { ...document, deletedAt: new Date().toISOString() })
      })
    },
  }
}
