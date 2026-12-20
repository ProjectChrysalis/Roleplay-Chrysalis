import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, CaretDown, Plus, Trash } from '@phosphor-icons/react'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { createToast } from '@/lib/notifications'
import { useApp } from '@/lib/store'
import {
  BASE, FIELD_NAME, addField, defaultJsonSchema, effectiveSchema, fieldRows, moveField, renameField, setFieldDef, toggleShown,
} from '@/lib/preset-schema'
import type { Preset, PresetJsonSchema, SchemaField } from '@/lib/types'

const toast = createToast('presets')

const JOINS: Record<string, string> = { '\n\n': 'Blank line', '\n': 'New line', ' ': 'Space' }
const TYPES = ['string', 'number', 'integer', 'boolean'] as const

/** Text that commits on blur or Enter, so a half-typed value never reaches
 *  the preset (renames, choice lists and raw JSON would break mid-edit). */
function useDraft(value: string) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return [draft, setDraft] as const
}

function CommitInput({ value, onCommit, ...props }: { value: string; onCommit: (v: string) => void } & Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange'>) {
  const [draft, setDraft] = useDraft(value)
  return (
    <Input
      {...props}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== value) onCommit(draft) }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
    />
  )
}

function CommitTextarea({ value, onCommit, ...props }: { value: string; onCommit: (v: string) => void } & Omit<React.ComponentProps<typeof Textarea>, 'value' | 'onChange'>) {
  const [draft, setDraft] = useDraft(value)
  return <Textarea {...props} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => { if (draft !== value) onCommit(draft) }} />
}

const parseObject = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch { return null }
}

/**
 * Structured replies: the model answers in a JSON object, the reader sees
 * only the shown fields. Base fields are always asked for; a field added to a
 * section is asked for only while that section is on.
 */
export function SchemaPanel({ preset }: { preset: Preset }) {
  const updatePreset = useApp((s) => s.updatePreset)
  const ro = preset.readOnly
  const schema = preset.jsonSchema
  const up = (patch: Partial<Preset> | null, fail?: string) => {
    if (!patch) { if (fail) toast.error(fail); return }
    updatePreset(preset.id, patch)
  }
  const upSchema = (patch: Partial<PresetJsonSchema>) => up({ jsonSchema: { ...(schema ?? defaultJsonSchema()), ...patch } })

  const [newName, setNewName] = useState('')
  const [newSource, setNewSource] = useState<string>(BASE)
  const sections = [...preset.sections].sort((a, b) => a.order - b.order)
  const sourceLabel = (id: string) => (id === BASE ? 'Base (always)' : sections.find((s) => s.id === id)?.name ?? id)
  const rows = schema ? fieldRows(preset) : []

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5">
      <section className="flex flex-col gap-1.5">
        <label className="flex items-start justify-between gap-3">
          <span className="text-sm">
            Structured replies
            <span className="mt-0.5 block text-[11px] font-normal leading-relaxed text-muted-foreground">
              The model answers in JSON with the fields below. The reader sees only the shown fields, joined in order; the rest (planning notes, warm-ups) stay hidden and are kept with the message. Needs a chat completion connection that supports JSON schema output.
            </span>
          </span>
          <Switch
            checked={!!schema}
            onCheckedChange={(v) => updatePreset(preset.id, { jsonSchema: v ? defaultJsonSchema() : undefined })}
            disabled={ro}
            aria-label="Structured replies"
          />
        </label>
      </section>

      {schema && (
        <>
          <section className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Schema name</Label>
              <CommitInput
                value={schema.name ?? 'reply'} disabled={ro} aria-label="Schema name" className="h-8 text-xs"
                onCommit={(v) => (/^[A-Za-z0-9_-]{1,64}$/.test(v) ? upSchema({ name: v }) : toast.error('Use letters, numbers, - and _ only'))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Join shown fields with</Label>
              <Select value={schema.join ?? '\n\n'} onValueChange={(v) => v != null && upSchema({ join: v })} disabled={ro}>
                <SelectTrigger className="h-8 text-xs" aria-label="Join shown fields with">
                  <SelectValue>{(v) => JOINS[v as string] ?? 'Custom'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(JOINS).map(([k, label]) => <SelectItem key={label} value={k}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center justify-between gap-3 self-end pb-1.5">
              <span className="text-xs">Strict</span>
              <Switch checked={schema.strict !== false} onCheckedChange={(v) => upSchema({ strict: v })} disabled={ro} aria-label="Strict schema" />
            </label>
          </section>

          <section className="flex flex-col gap-2 border-t border-border pt-4">
            <Label className="text-xs">Fields, in the order the model writes them</Label>
            {rows.length === 0 && <p className="text-xs text-muted-foreground">No fields yet. Add one below.</p>}
            {rows.map((row, i) => (
              <div key={row.name} className="flex flex-col gap-2 rounded-md border border-border px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CommitInput
                    value={row.name} disabled={ro} aria-label={`Name of field ${row.name}`} className="h-7 w-44 font-mono text-xs"
                    onCommit={(v) => up(renameField(preset, row.name, v.trim()), 'That name is invalid or already used')}
                  />
                  <label className="flex items-center gap-1.5 text-xs">
                    <Checkbox checked={row.shown} onCheckedChange={() => up(toggleShown(preset, row.name))} disabled={ro} aria-label={`Show ${row.name}`} />
                    Shown
                  </label>
                  <div className="ml-auto flex items-center gap-0.5">
                    <Button variant="ghost" size="icon-sm" className="size-6 p-0" disabled={ro || i === 0} aria-label={`Move ${row.name} up`} onClick={() => up(moveField(preset, row.name, -1))}>
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" className="size-6 p-0" disabled={ro || i === rows.length - 1} aria-label={`Move ${row.name} down`} onClick={() => up(moveField(preset, row.name, 1))}>
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {row.sources.map((src) => (
                  <FieldDefEditor
                    key={src.id} name={row.name} label={src.id === BASE ? 'Base (always)' : `While “${src.label}” is on`} def={src.def} readOnly={ro}
                    onChange={(def) => up(setFieldDef(preset, row.name, src.id, def))}
                  />
                ))}
              </div>
            ))}
            {!ro && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="field_name" aria-label="New field name" className="h-8 w-40 font-mono text-xs" />
                <Select value={newSource} onValueChange={(v) => v && setNewSource(v)}>
                  <SelectTrigger className="h-8 w-52 text-xs" aria-label="Where the field is asked for">
                    <SelectValue>{(v) => sourceLabel(v as string)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={BASE}>Base (always)</SelectItem>
                    {sections.map((s) => <SelectItem key={s.id} value={s.id}>While “{s.name || s.id}” is on</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline" size="sm" className="text-xs" disabled={!FIELD_NAME.test(newName.trim())}
                  onClick={() => {
                    const patch = addField(preset, newName.trim(), newSource)
                    if (!patch) { toast.error('That field is already defined there'); return }
                    up(patch)
                    setNewName('')
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />Add field
                </Button>
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              A section can also redefine a base field (for example a different list of choices) while it is on. Every field is required and nothing else is allowed. The live stream shows up to eight shown fields.
            </p>
          </section>

          <section className="flex flex-col gap-2 border-t border-border pt-4">
            <RawJson preset={preset} onApply={(v) => up({ jsonSchema: v })} readOnly={ro} />
          </section>
        </>
      )}
    </div>
  )
}

function FieldDefEditor({ name, label, def, readOnly, onChange }: { name: string; label: string; def: SchemaField; readOnly: boolean; onChange: (def: SchemaField | null) => void }) {
  const type = typeof def.type === 'string' ? def.type : 'string'
  const choices = Array.isArray(def.enum) ? def.enum.map(String) : []
  const set = (key: string, value: unknown) => {
    const next = { ...def }
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete next[key]
    else next[key] = value
    onChange(next)
  }
  return (
    <Collapsible className="rounded border border-dashed border-border">
      <div className="flex items-center gap-2 px-2 py-1">
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground">
          <CaretDown className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
          <Badge variant="outline" className="text-[10px]">{type}</Badge>
          {choices.length > 0 && <Badge variant="outline" className="text-[10px]">{choices.length} choices</Badge>}
          {typeof def.pattern === 'string' && <Badge variant="outline" className="text-[10px]">pattern</Badge>}
        </CollapsibleTrigger>
        {!readOnly && (
          <Button variant="ghost" size="icon-sm" className="size-6 p-0 text-muted-foreground hover:text-destructive" aria-label={`Remove ${name} (${label})`} onClick={() => onChange(null)}>
            <Trash className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
      <CollapsibleContent className="flex flex-col gap-2 px-2 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={type} onValueChange={(v) => v && set('type', v)} disabled={readOnly}>
            <SelectTrigger className="h-7 w-28 text-xs" aria-label={`Type of ${name}`}><SelectValue /></SelectTrigger>
            <SelectContent>{TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
          </Select>
          <CommitInput
            value={typeof def.description === 'string' ? def.description : ''} disabled={readOnly} placeholder="Description (optional)"
            aria-label={`Description of ${name}`} className="h-7 min-w-40 flex-1 text-xs" onCommit={(v) => set('description', v)}
          />
        </div>
        {type === 'string' && (
          <>
            <Label className="text-[11px] text-muted-foreground">Choices, one per line (blank = free text)</Label>
            <CommitTextarea
              value={choices.join('\n')} rows={Math.min(6, Math.max(2, choices.length))} disabled={readOnly} aria-label={`Choices for ${name}`} className="text-xs"
              onCommit={(v) => set('enum', v.split('\n').map((x) => x.trim()).filter(Boolean))}
            />
            <CommitInput
              value={typeof def.pattern === 'string' ? def.pattern : ''} disabled={readOnly} placeholder="Pattern (optional regular expression)"
              aria-label={`Pattern for ${name}`} className="h-7 font-mono text-xs" onCommit={(v) => set('pattern', v)}
            />
          </>
        )}
        <Label className="text-[11px] text-muted-foreground">As JSON</Label>
        <CommitTextarea
          value={JSON.stringify(def, null, 2)} rows={4} disabled={readOnly} aria-label={`JSON for ${name}`} className="font-mono text-[11px]"
          onCommit={(v) => { const obj = parseObject(v); if (obj) onChange(obj); else toast.error(`${name}: not a JSON object`) }}
        />
      </CollapsibleContent>
    </Collapsible>
  )
}

function RawJson({ preset, onApply, readOnly }: { preset: Preset; onApply: (v: PresetJsonSchema) => void; readOnly: boolean }) {
  const preview = effectiveSchema(preset)
  return (
    <>
      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <CaretDown className="size-3" aria-hidden="true" />Request schema with the sections that are on now
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-2 text-[11px]">{JSON.stringify(preview, null, 2)}</pre>
        </CollapsibleContent>
      </Collapsible>
      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <CaretDown className="size-3" aria-hidden="true" />Edit base settings as JSON
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-1 pt-2">
          <CommitTextarea
            value={JSON.stringify(preset.jsonSchema, null, 2)} rows={10} disabled={readOnly} aria-label="Schema settings as JSON" className="font-mono text-[11px]"
            onCommit={(v) => {
              const obj = parseObject(v)
              if (!obj || !obj.value || typeof obj.value !== 'object') { toast.error('Needs a JSON object with a "value" schema'); return }
              onApply(obj as PresetJsonSchema)
            }}
          />
          <p className="text-[11px] text-muted-foreground">Name, strict, base schema (value), order, show and join. Section fields are edited above.</p>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}
