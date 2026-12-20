// Structured reply editing: the preset's base schema plus the fields each
// section adds while it is active. Pure, so the editor and tests share it.
import type { Preset, PresetJsonSchema, PromptSection, SchemaField } from './types.js'

export const FIELD_NAME = /^[A-Za-z0-9_]{1,64}$/
/** Source id of the base schema (sections use their own ids). */
export const BASE = '__base'

export interface FieldRow {
  name: string
  shown: boolean
  /** Where the field is defined: BASE and/or section ids, in prompt order. */
  sources: { id: string; label: string; def: SchemaField }[]
}

export function defaultJsonSchema(): PresetJsonSchema {
  return { name: 'reply', strict: true, value: { type: 'object', properties: { reply: { type: 'string' } } }, show: ['reply'], join: '\n\n' }
}

const sortedSections = (preset: Preset) => [...preset.sections].sort((a, b) => a.order - b.order)

/** Every field name in write order: `order` first, then the rest as found
 *  (base, then sections in prompt order). */
export function fieldNames(preset: Preset): string[] {
  const found: string[] = []
  const add = (props: Record<string, SchemaField> | undefined) => {
    for (const k of Object.keys(props ?? {})) if (!found.includes(k)) found.push(k)
  }
  add(preset.jsonSchema?.value.properties)
  for (const s of sortedSections(preset)) add(s.jsonSchema?.properties)
  const order = preset.jsonSchema?.order ?? []
  const rank = (k: string) => {
    const i = order.indexOf(k)
    return i < 0 ? order.length + found.indexOf(k) : i
  }
  return found.sort((a, b) => rank(a) - rank(b))
}

export function fieldRows(preset: Preset): FieldRow[] {
  const schema = preset.jsonSchema
  const shownList = showList(preset)
  return fieldNames(preset).map((name) => {
    const sources: FieldRow['sources'] = []
    const base = schema?.value.properties?.[name]
    if (base) sources.push({ id: BASE, label: 'Base', def: base })
    for (const s of sortedSections(preset)) {
      const def = s.jsonSchema?.properties[name]
      if (def) sources.push({ id: s.id, label: s.name || s.id, def })
    }
    return { name, shown: shownList.includes(name), sources }
  })
}

/** The shown fields; with no `show` list every string field shows. */
export function showList(preset: Preset): string[] {
  const schema = preset.jsonSchema
  if (!schema) return []
  if (schema.show?.length) return schema.show
  const strings: string[] = []
  for (const name of fieldNames(preset)) {
    const defs = [schema.value.properties?.[name], ...preset.sections.map((s) => s.jsonSchema?.properties[name])]
    if (defs.some((d) => d && d.type === 'string')) strings.push(name)
  }
  return strings
}

/** A preset patch that sets one field definition on a source; `def` null
 *  removes it there. Removing the last definition drops the name from
 *  `order` and `show`. */
export function setFieldDef(preset: Preset, name: string, source: string, def: SchemaField | null): Partial<Preset> {
  const schema = preset.jsonSchema ?? defaultJsonSchema()
  let jsonSchema = schema
  let sections = preset.sections
  if (source === BASE) {
    const properties = { ...schema.value.properties }
    if (def) properties[name] = def
    else delete properties[name]
    jsonSchema = { ...schema, value: { ...schema.value, properties } }
  } else {
    sections = preset.sections.map((s) => {
      if (s.id !== source) return s
      const properties = { ...s.jsonSchema?.properties }
      if (def) properties[name] = def
      else delete properties[name]
      return Object.keys(properties).length ? { ...s, jsonSchema: { properties } } : withoutSchema(s)
    })
  }
  const stillThere = !!jsonSchema.value.properties?.[name] || sections.some((s) => s.jsonSchema?.properties[name])
  if (!stillThere) jsonSchema = { ...jsonSchema, order: jsonSchema.order?.filter((k) => k !== name), show: jsonSchema.show?.filter((k) => k !== name) }
  return { jsonSchema, ...(sections !== preset.sections ? { sections } : {}) }
}

/** Adds a new field (a string by default) where it is asked for, placed last
 *  and shown. Null when the name is invalid or already defined there. */
export function addField(preset: Preset, name: string, source: string): Partial<Preset> | null {
  if (!FIELD_NAME.test(name)) return null
  const row = fieldRows(preset).find((r) => r.name === name)
  if (row?.sources.some((s) => s.id === source)) return null
  const names = fieldNames(preset)
  const patch = setFieldDef(preset, name, source, row?.sources[0]?.def ?? { type: 'string' })
  const schema = patch.jsonSchema!
  if (row) return patch
  const show = showList(preset)
  return { ...patch, jsonSchema: { ...schema, order: [...names, name], show: [...show, name] } }
}

/** Renames a field everywhere it is defined. Null when the new name is
 *  invalid or taken. */
export function renameField(preset: Preset, from: string, to: string): Partial<Preset> | null {
  if (from === to) return {}
  if (!FIELD_NAME.test(to) || fieldNames(preset).includes(to)) return null
  const swap = (props: Record<string, SchemaField> | undefined) =>
    props ? Object.fromEntries(Object.entries(props).map(([k, v]) => [k === from ? to : k, v])) : props
  const schema = preset.jsonSchema ?? defaultJsonSchema()
  const sub = (list: string[] | undefined) => list?.map((k) => (k === from ? to : k))
  return {
    jsonSchema: { ...schema, value: { ...schema.value, properties: swap(schema.value.properties) }, order: sub(schema.order), show: sub(schema.show) },
    sections: preset.sections.map((s) => (s.jsonSchema?.properties[from] ? { ...s, jsonSchema: { properties: swap(s.jsonSchema.properties)! } } : s)),
  }
}

/** Moves a field one place up or down in write order. Shown fields keep
 *  write order too, so the live stream and the saved reply match. */
export function moveField(preset: Preset, name: string, dir: -1 | 1): Partial<Preset> {
  const names = fieldNames(preset)
  const i = names.indexOf(name)
  const j = i + dir
  if (i < 0 || j < 0 || j >= names.length) return {}
  ;[names[i], names[j]] = [names[j]!, names[i]!]
  const schema = preset.jsonSchema ?? defaultJsonSchema()
  const show = schema.show?.length ? names.filter((k) => schema.show!.includes(k)) : schema.show
  return { jsonSchema: { ...schema, order: names, ...(show ? { show } : {}) } }
}

export function toggleShown(preset: Preset, name: string): Partial<Preset> {
  const schema = preset.jsonSchema ?? defaultJsonSchema()
  const current = showList(preset)
  const next = current.includes(name) ? current.filter((k) => k !== name) : [...current, name]
  const names = fieldNames(preset)
  return { jsonSchema: { ...schema, show: names.filter((k) => next.includes(k)) } }
}

/** The schema a reply asks for when exactly the enabled sections are
 *  active (conditions and generation-type triggers can switch more off). */
export function effectiveSchema(preset: Preset): Record<string, unknown> | null {
  const schema = preset.jsonSchema
  if (!schema) return null
  const props: Record<string, SchemaField> = { ...schema.value.properties }
  for (const s of sortedSections(preset)) if (s.enabled && s.jsonSchema) Object.assign(props, s.jsonSchema.properties)
  const order = schema.order ?? []
  const keys = Object.keys(props)
  const rank = (k: string) => {
    const i = order.indexOf(k)
    return i < 0 ? order.length + keys.indexOf(k) : i
  }
  keys.sort((a, b) => rank(a) - rank(b))
  const { properties: _p, required: _r, additionalProperties: _a, ...rest } = schema.value
  return { ...rest, type: 'object', properties: Object.fromEntries(keys.map((k) => [k, props[k]])), required: keys, additionalProperties: false }
}

function withoutSchema(s: PromptSection): PromptSection {
  const { jsonSchema: _j, ...rest } = s
  return rest
}
