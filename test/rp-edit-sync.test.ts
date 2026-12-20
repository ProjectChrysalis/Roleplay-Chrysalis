import { afterAll, afterEach, expect, test } from 'bun:test'

const descriptors = new Map(['location', 'window', 'localStorage', 'WebSocket'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
const previousBase = process.env.BASE_URL
process.env.BASE_URL = '/app/admin/roleplay/'
Object.defineProperty(globalThis, 'location', { configurable: true, value: { pathname: '/app/admin/roleplay/', protocol: 'http:', host: 'localhost' } })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: globalThis.localStorage, matchMedia: () => ({ matches: false }) } })
Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: class { close() {} } })
const { useApp } = await import('../src/lib/store')
const { cardToCharacter, characterToCard, enginePersonaToUI, enginePresetToUI, groupToCharacter, presetToEngine } = await import('../src/lib/engine')
const { buildDefaultPreset, defaultSettings } = await import('../src/lib/seed')
const { saves } = await import('../src/lib/save-queue')
import type { RegexScript } from '../src/lib/types'
const { engineMessageToUI, engineChatToUI } = await import('../src/lib/engine')
useApp.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
const originalFetch = globalThis.fetch
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

test('swipe thinking and time override stale message metadata, including an empty thought', async () => {
  const stored = { id: 'thinking-reply', name: 'Test', charId: 'test', role: 'char' as const, at: 1,
    text: 'Second reply', swipes: ['First reply', 'Second reply', 'No thought'], swipe: 1,
    extra: { presetName: 'Stale preset', reasoning: 'First plan', reasoningMs: 11000, swipeMeta: [
      { presetName: 'First preset', reasoning: 'First plan', reasoningMs: 11000 }, { presetName: 'Second preset', reasoning: 'Second plan', reasoningMs: 22000 }, {},
    ] },
  }
  const adapted = engineMessageToUI(stored)
  expect(adapted.swipes[1]).toMatchObject({ reasoning: 'Second plan', reasoningTime: 22 })
  expect(engineMessageToUI({ ...stored, swipe: 2 }).swipes[2]?.reasoning).toBeUndefined()
  const meta = { id: 'thinking-chat', title: 'Test', characterId: 'test' }
  useApp.setState({ chats: [engineChatToUI(meta, [stored])], streaming: null })
  globalThis.fetch = (async (_input, init) => {
    const index = JSON.parse(String(init?.body)).index as number
    return Response.json({ message: { ...stored, swipe: index, text: stored.swipes[index] }, swipe: index, count: 3 })
  }) as typeof fetch
  for (const index of [0, 1, 2, 1]) {
    useApp.getState().setSwipe(meta.id, stored.id, index)
    await pause(20)
    const message = useApp.getState().chats[0]?.messages[0]
    const chosen = message?.swipes[message.activeSwipe]
    expect(chosen?.reasoning).toBe(index === 0 ? 'First plan' : index === 1 ? 'Second plan' : undefined)
    expect(chosen?.reasoningTime).toBe(index === 0 ? 11 : index === 1 ? 22 : undefined)
    expect(chosen?.presetName).toBe(index === 0 ? 'First preset' : index === 1 ? 'Second preset' : undefined)
  }
})
afterEach(async () => { await saves.settled(); globalThis.fetch = originalFetch })
afterAll(() => {
  if (previousBase === undefined) delete process.env.BASE_URL
  else process.env.BASE_URL = previousBase
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})

test('character edits retain opaque metadata and send explicit clears', () => {
  const card = { name: 'Test', spec: 'chara_card_v3', spec_version: '3.0', character_book: { entries: [] }, optional: null,
    extensions: { custom: { all: ['retained'] } }, studio: { future: { nested: true } }, system_prompt: 'old', tags: ['old'] }
  const character = cardToCharacter(card, 'test')
  const saved = characterToCard({ ...character, name: 'Edited', systemPromptOverride: '', tags: [] })
  expect(saved).toMatchObject({ name: 'Edited', spec: 'chara_card_v3', spec_version: '3.0', character_book: card.character_book,
    optional: null, extensions: card.extensions, studio: { future: { nested: true } }, system_prompt: '', tags: [] })
})

test('persona edits retain fields the UI does not know', () => {
  const persona = enginePersonaToUI({ id: 'test', name: 'Test', future: { fields: [1, 2] } }, null)
  expect({ ...persona, description: 'Edited' }).toMatchObject({ future: { fields: [1, 2] }, description: 'Edited' })
})

test('preset edits preserve unknown fields, prompt metadata and inactive layouts', () => {
  const wire = { ...presetToEngine(buildDefaultPreset()), name: 'Test', future: { exact: null }, studio: { ...buildDefaultPreset(), future: 'studio',
    sections: [{ ...buildDefaultPreset().sections[0]!, custom: 42 }] },
    prompts: [{ identifier: 'main', name: 'Main', marker: true, role: 'system', content: 'old', custom: { keep: true } },
      { identifier: 'inactive', content: 'retain inactive' }],
    prompt_order: [{ character_id: 100000, order: [{ identifier: 'inactive', enabled: true }] },
      { character_id: 100001, custom: 'layout', order: [{ identifier: 'main', enabled: true, extra: 'entry' }] }],
  }
  const preset = enginePresetToUI(wire, 'test')
  preset.sections[0] = { ...preset.sections[0]!, content: 'Edited', enabled: false }
  preset.samplers.temperature.enabled = false
  const saved = presetToEngine(preset)
  expect(saved).toMatchObject({ future: { exact: null }, studio: { future: 'studio' } })
  expect(saved.studio).not.toHaveProperty('engineExtras')
  expect(saved.prompts).toContainEqual({ identifier: 'inactive', content: 'retain inactive' })
  expect(saved.prompts?.find((p) => p.identifier === 'main')).toMatchObject({ content: 'Edited', custom: { keep: true } })
  expect(saved.prompt_order?.find((o) => o.character_id === 100000)).toEqual(wire.prompt_order[0])
  expect(saved.prompt_order?.find((o) => o.character_id === 100001)).toMatchObject({ custom: 'layout', order: [{ identifier: 'main', enabled: false, extra: 'entry' }] })
  expect(saved.temperature).toBeUndefined()
  expect(enginePresetToUI(saved, 'test').sections[0]?.content).toBe('Edited')
  expect(enginePresetToUI(saved, 'test').sections[0]?.enabled).toBe(false)
})

test('refresh waits for delayed settings, card and preset writes and never flashes old values', async () => {
  let ui = defaultSettings()
  let card = characterToCard(cardToCharacter({ name: 'Before' }, 'test'))
  let preset = { ...presetToEngine({ ...buildDefaultPreset(), id: 'test', name: 'Before', readOnly: false }), id: 'test' }
  const library = { qrSets: [], themes: [], backgrounds: [], tags: [], folders: [], connectionProfiles: [] }
  let bootstrapReads = 0
  const saved: string[] = []
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (init?.method === 'PUT') {
      await pause(15)
      const body = JSON.parse(String(init.body))
      if (url.endsWith('/settings')) ui = body.ui ?? ui
      if (url.endsWith('/characters/test')) card = body
      if (url.endsWith('/presets/test')) preset = body
      saved.push(url)
      return Response.json({ ok: true })
    }
    if (url.includes('/bootstrap')) {
      bootstrapReads++
      return Response.json({ settings: { model: null, personaId: null, ui }, library, characters: [{ ...card, id: 'test' }], presets: [preset],
        personas: [], groups: [], lorebooks: [], regex: [], chats: [], databank: { files: [] }, activeChat: null })
    }
    if (url.endsWith('/models')) return Response.json({ models: [] })
    if (url.endsWith('/connections')) return Response.json({ connections: [] })
    return Response.json({})
  }) as typeof fetch
  useApp.setState({ boot: 'ready', activeChatId: null, settings: ui, characters: [cardToCharacter(card, 'test')], presets: [enginePresetToUI(preset, 'test')] })
  const states: string[] = []
  const stop = useApp.subscribe((state) => states.push(JSON.stringify({ name: state.characters[0]?.name, preset: state.presets[0]?.name, toggle: state.settings.showTimestamps })))
  useApp.getState().updateCharacter('test', { name: 'Newest card' })
  useApp.getState().updatePreset('test', { name: 'Newest preset' })
  useApp.getState().updateSettings({ showTimestamps: false })
  const from = states.length
  const hydrate = useApp.getState().hydrate()
  await pause(20)
  expect(bootstrapReads).toBe(0)
  expect(useApp.getState().characters[0]?.name).toBe('Newest card')
  await hydrate
  stop()
  expect(bootstrapReads).toBe(1)
  expect(saved).toHaveLength(3)
  expect(useApp.getState().bootError).toBeNull()
  expect(useApp.getState().characters[0]?.name).toBe('Newest card')
  expect(useApp.getState().presets[0]?.name).toBe('Newest preset')
  expect(useApp.getState().settings.showTimestamps).toBe(false)
  for (const state of states.slice(from)) expect(JSON.parse(state)).toEqual({ name: 'Newest card', preset: 'Newest preset', toggle: false })
})

test('agent-authored generation controls survive a UI round trip', () => {
  const wire = { name: 'Controls', reasoning: 'medium', reasoningTags: { open: '<think>', close: '</think>' }, thinkingBudget: 1234,
    prompts: [{ identifier: 'custom', content: 'Only swipes', injection_position: 1, injection_depth: 2, injection_trigger: ['swipe'] }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'custom', enabled: true }] }] }
  const ui = enginePresetToUI(wire, 'controls')
  expect(ui.sections[0]).toMatchObject({ position: 'in-chat', depth: 2, injectionTriggers: ['swipe'] })
  const saved = presetToEngine(ui)
  expect(saved).toMatchObject({ reasoning: 'medium', reasoningTags: wire.reasoningTags, thinkingBudget: 1234 })
  expect(saved.prompts?.[0]).toMatchObject({ injection_position: 'absolute', injection_depth: 2, injection_trigger: ['swipe'] })
})

test('editing the first fallback layout does not switch to a different layout', () => {
  const wire = { name: 'Layouts', prompts: [{ identifier: 'first', content: 'first' }, { identifier: 'second', content: 'second' }],
    prompt_order: [{ character_id: 7, order: [{ identifier: 'first', enabled: true }] }, { character_id: 8, order: [{ identifier: 'second', enabled: true }] }] }
  const ui = enginePresetToUI(wire, 'layouts')
  ui.sections[0]!.content = 'edited'
  const saved = presetToEngine(ui)
  expect(saved.prompt_order?.map((layout) => layout.character_id)).toEqual([7, 8])
  expect(enginePresetToUI(saved, 'layouts').sections[0]).toMatchObject({ id: 'first', content: 'edited' })
})

test('a snapshot read before an edit cannot overwrite that edit when it arrives late', async () => {
  let ui = defaultSettings()
  let card = characterToCard(cardToCharacter({ name: 'Before' }, 'test'))
  const preset = { ...presetToEngine({ ...buildDefaultPreset(), id: 'test', readOnly: false }), id: 'test' }
  const library = { qrSets: [], themes: [], backgrounds: [], tags: [], folders: [], connectionProfiles: [] }
  let first = true
  let deliver!: () => void
  let started!: () => void
  const reading = new Promise<void>((resolve) => { started = resolve })
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      if (url.endsWith('/settings')) ui = body.ui ?? ui
      if (url.endsWith('/characters/test')) card = body
      return Response.json({ ok: true })
    }
    if (url.includes('/bootstrap')) {
      const snapshot = Response.json({ settings: { model: null, personaId: null, ui }, library, characters: [{ ...card, id: 'test' }], presets: [preset],
        personas: [], groups: [], lorebooks: [], regex: [], chats: [], databank: { files: [] }, activeChat: null })
      if (first) {
        first = false
        return new Promise<Response>((resolve) => { deliver = () => resolve(snapshot); started() })
      }
      return snapshot
    }
    return Response.json(url.endsWith('/models') ? { models: [] } : { connections: [] })
  }) as typeof fetch
  useApp.setState({ boot: 'ready', activeChatId: null, settings: ui, characters: [cardToCharacter(card, 'test')], presets: [enginePresetToUI(preset, 'test')] })
  const hydrate = useApp.getState().hydrate()
  await reading
  useApp.getState().updateCharacter('test', { name: 'Latest' })
  useApp.getState().updateSettings({ showTimestamps: false })
  deliver()
  await hydrate
  expect(useApp.getState().characters[0]?.name).toBe('Latest')
  expect(useApp.getState().settings.showTimestamps).toBe(false)
  await saves.settled()
  await useApp.getState().hydrate()
  expect(useApp.getState().characters[0]?.name).toBe('Latest')
  expect(useApp.getState().settings.showTimestamps).toBe(false)
})

test('a chat reads its summaries as parts, and an edit sends the parts instead of the flat text', async () => {
  const { chatPatchOf } = await import('../src/lib/engine')
  const base = { id: 'sum-chat', title: 'Test', characterId: 'test' }
  const parts = [{ id: 'a', text: 'They met.', from: null, to: 'm4' }, { id: 'b', text: 'They argued.', from: 'm4', to: 'm9' }]
  expect(engineChatToUI({ ...base, summary: 'They met.\n\nThey argued.', summaryParts: parts }, []).summaryParts).toEqual(parts)
  // a chat from before parts, or one whose summary was rewritten on disk: one part
  expect(engineChatToUI({ ...base, summary: 'Old running summary.' }, []).summaryParts).toEqual([{ id: 's0', text: 'Old running summary.' }])
  expect(engineChatToUI({ ...base, summary: 'Rewritten by hand.', summaryParts: parts }, []).summaryParts).toEqual([{ id: 's0', text: 'Rewritten by hand.' }])
  expect(engineChatToUI(base, []).summaryParts).toEqual([])
  expect(chatPatchOf({ summaryParts: [{ ...parts[0]!, text: 'They met at the bar.' }, parts[1]!], summary: 'ignored' }))
    .toEqual({ summaryParts: [{ id: 'a', text: 'They met at the bar.' }, { id: 'b', text: 'They argued.' }] })
  expect(chatPatchOf({ summary: 'typed with no parts yet' })).toEqual({ summary: 'typed with no parts yet' })
})

test('saving a scene writes the whole lorebook once, then binds it to the chat', async () => {
  const meta = { id: 'scene-chat', title: 'Harbor night', characterId: 'test' }
  useApp.setState({ chats: [engineChatToUI(meta, [])], lorebooks: [] })
  const calls: { method: string; url: string; body: Record<string, unknown> }[] = []
  globalThis.fetch = (async (input, init) => {
    calls.push({ method: String(init?.method), url: String(input), body: JSON.parse(String(init?.body ?? '{}')) })
    return Response.json({ ok: true })
  }) as typeof fetch
  const entry = { title: 'The compass', keys: ['compass', 'brass'], content: 'The traveler gave Aria a brass compass.' }
  const bookId = await useApp.getState().saveSceneEntry(meta.id, entry, null)
  // a new book named after the chat, already holding the entry when it is first stored
  expect(calls.map((c) => c.method)).toEqual(['PUT', 'PATCH'])
  expect(calls[0]!.url).toContain(`/lorebooks/${bookId}`)
  expect(calls[1]!.body).toEqual({ chatLorebookIds: [bookId] })
  const book = useApp.getState().lorebooks.find((b) => b.id === bookId)!
  expect(book.name).toBe('Harbor night scenes')
  expect(book.entries[0]).toMatchObject({ ...entry, status: 'normal', enabled: true })
  expect(useApp.getState().chats[0]!.chatLorebookIds).toEqual([bookId])
  // a second scene goes into the same book, on top, with no second binding
  calls.length = 0
  await useApp.getState().saveSceneEntry(meta.id, { ...entry, title: 'The storm' }, bookId)
  expect(calls.map((c) => c.method)).toEqual(['PUT'])
  expect(useApp.getState().lorebooks.find((b) => b.id === bookId)!.entries.map((e) => e.title)).toEqual(['The storm', 'The compass'])
  await expect(useApp.getState().saveSceneEntry(meta.id, entry, 'missing-book')).rejects.toThrow('Lorebook not found')
})

test('a preset saved without its studio sections is completed once, under its own id', async () => {
  const full = { ...presetToEngine({ ...buildDefaultPreset(), id: 'alpha', name: 'Alpha', readOnly: false }), id: 'alpha' }
  const stored = new Map<string, Record<string, unknown>>([
    // newest first on disk, so the boot order differs from the sorted list
    ['zeta', { id: 'zeta', name: 'Zeta', temperature: 0.7, studio: { folderId: 'fold_a' } }],
    ['alpha', full],
  ])
  const puts: string[] = []
  const library = { qrSets: [], themes: [], backgrounds: [], tags: [], folders: [{ id: 'fold_a', name: 'Imported', scope: 'presets' }], connectionProfiles: [] }
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (init?.method === 'PUT') {
      const id = url.split('/presets/')[1]
      if (id) { puts.push(id); stored.set(id, JSON.parse(String(init.body))) }
      return Response.json({ ok: true })
    }
    if (url.includes('/bootstrap')) {
      return Response.json({ settings: { model: null, personaId: null, ui: defaultSettings() }, library, characters: [], presets: [...stored.values()],
        personas: [], groups: [], lorebooks: [], regex: [], chats: [], databank: { files: [] }, activeChat: null })
    }
    return Response.json(url.endsWith('/models') ? { models: [] } : { connections: [] })
  }) as typeof fetch
  useApp.setState({ boot: 'ready', activeChatId: null, characters: [], presets: [] })
  await useApp.getState().hydrate()
  await saves.settled()
  expect(puts).toEqual(['zeta'])
  expect((stored.get('zeta') as { studio?: { sections?: unknown[]; folderId?: string } }).studio).toMatchObject({ folderId: 'fold_a', sections: expect.any(Array) })
  expect(stored.get('alpha')).toBe(full)
  // the saved shape is complete: reading it back writes nothing
  await useApp.getState().hydrate()
  await saves.settled()
  expect(puts).toEqual(['zeta'])
})

test('duplicating a preset copies its own regex scripts onto the copy', async () => {
  const preset = { ...buildDefaultPreset(), id: 'source', name: 'Source', readOnly: false, isDefault: false }
  const script: RegexScript = { id: 'rx_one', name: 'Tidy', scope: 'preset', scopeTargetId: 'source', find: 'a', replace: 'b', flags: 'g',
    placements: { userInput: false, aiOutput: true, slash: false, wi: false, reasoning: false }, markdownOnly: true, promptOnly: false,
    minDepth: null, maxDepth: null, trimStrings: [], runOnEdit: true, macroMode: 'none', enabled: true, order: 0 }
  const global: RegexScript = { ...script, id: 'rx_global', scope: 'global', scopeTargetId: null }
  useApp.setState({ presets: [preset], regexScripts: [script, global] })
  const puts: string[] = []
  globalThis.fetch = (async (input, init) => { if (init?.method === 'PUT') puts.push(new URL(String(input), 'http://x').pathname); return Response.json({ ok: true }) }) as typeof fetch
  const copyId = useApp.getState().duplicatePreset('source')
  await saves.settled()
  const copied = useApp.getState().regexScripts.filter((r) => r.scopeTargetId === copyId)
  expect(copied).toHaveLength(1)
  expect(copied[0]).toMatchObject({ name: 'Tidy', find: 'a', enabled: true })
  expect(copied[0]?.id).not.toBe('rx_one')
  expect(useApp.getState().regexScripts).toHaveLength(3)
  expect(puts.some((p) => p.endsWith(`/regex/${copied[0]?.id}`))).toBe(true)
})

test('a group names only its own members, whatever list it is built from', () => {
  const library = ['Ann', 'Bo', 'Cy', 'Di'].map((name) => cardToCharacter({ name }, name.toLowerCase()))
  const group = groupToCharacter({ id: 'g', name: 'Party', memberIds: ['cy', 'ann'] }, library)
  expect(group.description).toBe('Group chat with Cy, Ann.')
  expect(group.firstMessage).toBe('*Cy, Ann are here.*')
  expect(group.avatar).toBe(library[2]?.avatar)
})

test('opening a chat during a library refresh keeps its loaded messages', async () => {
  const meta = { id: 'opened-during-load', title: 'Opened', characterId: 'test', createdAt: 1, messageCount: 2, hasUser: true }
  const message = { id: 'loaded-reply', name: 'Test', charId: 'test', role: 'char' as const, text: 'Still here', at: 1 }
  const preset = { ...presetToEngine(buildDefaultPreset()), id: 'default' }
  let deliver!: () => void
  let started!: () => void
  const reading = new Promise<void>((resolve) => { started = resolve })
  globalThis.fetch = (async (input) => {
    const url = String(input)
    if (url.includes('/bootstrap')) {
      started()
      return new Promise<Response>((resolve) => { deliver = () => resolve(Response.json({
        settings: { model: null, personaId: null, ui: defaultSettings() },
        library: { qrSets: [], themes: [], backgrounds: [], tags: [], folders: [], connectionProfiles: [] },
        characters: [{ id: 'test', name: 'Test' }], presets: [preset], personas: [], groups: [], lorebooks: [], regex: [],
        chats: [meta], databank: { files: [] }, activeChat: null,
      })) })
    }
    return Response.json(url.endsWith('/models') ? { models: [] } : { connections: [] })
  }) as typeof fetch
  useApp.setState({ boot: 'ready', activeChatId: null, chats: [engineChatToUI(meta, [])] })
  const hydrate = useApp.getState().hydrate()
  await reading
  useApp.setState({ activeChatId: meta.id, chats: [{ ...engineChatToUI(meta, [message]), cursor: 'loaded-version' }] })
  deliver()
  await hydrate
  const chat = useApp.getState().chats.find((c) => c.id === meta.id)
  expect(chat?.messages.map((m) => m.swipes[m.activeSwipe]?.content)).toEqual(['Still here'])
  expect(chat?.cursor).toBe('loaded-version')
})

test('an upload resumes at the server offset after a lost chunk acknowledgement', async () => {
  const { uploadArchive } = await import('../src/lib/engine')
  const file = new File([new Uint8Array(24 * 1024 * 1024 + 1)], 'retry.zip')
  const state = { id: 'upload-probe', status: 'uploading', uploaded: 0, size: file.size, files: 1 }
  const offsets: number[] = []
  let stateReads = 0
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname.endsWith('/new')) return Response.json(state)
    if (init?.method === 'PUT') {
      const offset = Number(url.searchParams.get('offset'))
      expect(offset).toBe(state.uploaded)
      offsets.push(offset)
      state.uploaded += (init.body as Blob).size
      if (state.uploaded === state.size) state.status = 'ready'
      if (offsets.length === 3) throw new TypeError('Connection lost after the write')
      return Response.json(state)
    }
    stateReads++
    return Response.json(state)
  }) as typeof fetch
  const result = await uploadArchive(file)
  expect('state' in result && result.state.uploaded).toBe(file.size)
  expect(offsets).toEqual([0, 8 * 1024 * 1024, 16 * 1024 * 1024, 24 * 1024 * 1024])
  expect(stateReads).toBe(1)
})

test('boot reads the active transcript separately from library collections', async () => {
  const { fetchBootstrap } = await import('../src/lib/engine')
  const paths: string[] = []
  const transcript = { meta: { id: 'huge-chat' }, messages: [], version: 'current', from: 2, total: 2 }
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input), 'http://localhost')
    paths.push(url.pathname + url.search)
    if (url.pathname.endsWith('/bootstrap')) {
      expect(url.searchParams.has('chat')).toBe(false)
      return Response.json({ characters: [], groups: [], personas: [], presets: [], lorebooks: [], regex: [], chats: [], activeChat: null })
    }
    return Response.json(transcript)
  }) as typeof fetch
  const boot = await fetchBootstrap('huge-chat', 'held-version')
  expect(paths).toEqual(['/v1/apps/roleplay/bootstrap?paged=1', '/v1/apps/roleplay/chats/huge-chat?page=1&since=held-version'])
  expect(boot.activeChat).toEqual(transcript)
})

test('transcript loading assembles pages and restarts if a write changes the version', async () => {
  const { readChatTranscript } = await import('../src/lib/engine')
  const meta = { id: 'paged' }
  let restarted = false
  const requests: string[] = []
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input), 'http://localhost')
    requests.push(url.search)
    const offset = Number(url.searchParams.get('offset') ?? 0)
    if (offset === 1 && !restarted) { restarted = true; return Response.json({ error: 'Chat changed' }, { status: 409 }) }
    const version = restarted ? 'new' : 'old'
    return Response.json({ meta, messages: [{ id: String(offset), text: version }], from: offset, total: 3,
      beforeId: offset ? String(offset - 1) : null, version, next: offset < 2 ? offset + 1 : null })
  }) as typeof fetch
  const result = await readChatTranscript('paged')
  expect(result.messages.map((message) => message.id)).toEqual(['0', '1', '2'])
  expect(result.messages.map((message) => message.text)).toEqual(['new', 'new', 'new'])
  expect(result.from).toBeUndefined()
  expect(requests).toHaveLength(5)
})

test('preset imports use clean defaults and retain only their own hidden prompts', async () => {
  const dirty = { ...buildDefaultPreset(), id: 'dirty', readOnly: false, utilityPrompts: { ...buildDefaultPreset().utilityPrompts, newChat: 'LEAK' },
    samplers: { ...buildDefaultPreset().samplers, temperature: { enabled: true, value: 1.99 }, assistantPrefill: 'LEAK', stopStrings: ['LEAK'] },
    engineExtras: { prompts: [{ identifier: 'leaked', content: 'LEAK' }] },
    library: [buildDefaultPreset().sections[0]!], groups: [{ id: 'leak', name: 'LEAK', wrapFormat: 'xml' as const }], variables: [{ id: 'leak', name: 'LEAK', label: 'LEAK', type: 'text' as const, defaultValue: 'LEAK' }] }
  useApp.setState({ presets: [dirty], regexScripts: [] })
  let saved: Record<string, unknown> = {}
  globalThis.fetch = (async (_input, init) => { saved = JSON.parse(String(init?.body)); return Response.json({ ok: true }) }) as typeof fetch
  const source = { prompts: [{ identifier: 'main', name: 'Main', content: 'Imported' }, { identifier: 'hidden', content: 'Own hidden prompt' }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }], assistant_prefill: '' }
  const { preset } = await useApp.getState().importPreset(source, 'Clean')
  expect(preset.samplers.assistantPrefill).toBe('')
  expect(preset.samplers.stopStrings).toEqual([])
  expect(preset.samplers.temperature).toEqual(buildDefaultPreset().samplers.temperature)
  expect(preset.utilityPrompts).toEqual(buildDefaultPreset().utilityPrompts)
  expect(preset.library).toEqual([])
  expect(preset.groups).toEqual([])
  expect(preset.variables).toEqual([])
  expect(JSON.stringify(saved)).not.toContain('LEAK')
  expect(saved.prompts).toContainEqual({ identifier: 'hidden', content: 'Own hidden prompt' })
})

test('active preset settings save before debounced preset files and preview waits', async () => {
  const { promptPreview } = await import('../src/lib/engine')
  useApp.setState({ presets: [buildDefaultPreset(), { ...buildDefaultPreset(), id: 'chosen', isDefault: false }] })
  const calls: { url: string; body: Record<string, unknown> }[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    calls.push({ url, body: JSON.parse(String(init?.body)) })
    if (url.endsWith('/settings')) await gate
    return Response.json({ ok: true })
  }) as typeof fetch
  useApp.getState().updatePreset('chosen', { isDefault: true })
  await pause(10)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ body: { presetId: 'chosen' } })
  const preview = promptPreview('chat')
  await pause(10)
  expect(calls.some((c) => c.url.includes('/prompt/preview'))).toBe(false)
  release()
  await preview
  expect(calls.at(-1)?.url).toContain('/prompt/preview')
})

test('refresh restores settings presetId over conflicting default flags', async () => {
  const stock = { ...presetToEngine(buildDefaultPreset()), id: 'default' }
  const selected = { ...presetToEngine({ ...buildDefaultPreset(), id: 'selected', name: 'Selected', readOnly: false }), id: 'selected' }
  globalThis.fetch = (async (input) => {
    const url = String(input)
    if (url.includes('/bootstrap')) return Response.json({
      settings: { model: null, personaId: null, presetId: 'selected', ui: defaultSettings() },
      library: { qrSets: [], themes: [], backgrounds: [], tags: [], folders: [], connectionProfiles: [] },
      characters: [], presets: [stock, selected], personas: [], groups: [], lorebooks: [], regex: [], chats: [], databank: { files: [] }, activeChat: null,
    })
    return Response.json(url.endsWith('/models') ? { models: [] } : { connections: [] })
  }) as typeof fetch
  useApp.setState({ boot: 'ready', activeChatId: null, chats: [], presets: [buildDefaultPreset()] })
  await useApp.getState().hydrate()
  expect(useApp.getState().presets.filter((p) => p.isDefault).map((p) => p.id)).toEqual(['selected'])
})

test('removing imported extra samplers removes them from the saved request fields', async () => {
  const { presetImport } = await import('../src/lib/import-shapes')
  const imported = presetImport({
    prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'Rules' }],
    dry_multiplier: 0.8, xtc_probability: 0.5, negative_prompt: 'Avoid this',
    future: { keep: true },
  }, 'Imported')!
  const hydrated = enginePresetToUI(presetToEngine(imported), imported.id)
  expect(hydrated.extendedSamplers).toMatchObject({ dry_multiplier: 0.8, xtc_probability: 0.5, negative_prompt: 'Avoid this' })
  hydrated.extendedSamplers = {}
  const saved = presetToEngine(hydrated)
  expect(saved).not.toHaveProperty('dry_multiplier')
  expect(saved).not.toHaveProperty('xtc_probability')
  expect(saved).not.toHaveProperty('negative_prompt')
  expect(saved).toHaveProperty('future', { keep: true })
  expect(enginePresetToUI(saved, imported.id).extendedSamplers).toEqual({})
})

test('rapid preset switches save the last selection and preserve chat locks', async () => {
  const { chatPresetId } = await import('../src/lib/store')
  const presets = [buildDefaultPreset(), ...['alpha', 'beta'].map((id) => ({ ...buildDefaultPreset(), id, readOnly: false, isDefault: false }))]
  useApp.setState({ presets })
  let active = 'default'
  const flags = new Map<string, boolean>()
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body))
    await pause(body.presetId === 'alpha' ? 20 : 1)
    if (url.endsWith('/settings')) active = body.presetId
    if (url.includes('/presets/')) flags.set(body.id, body.studio.isDefault)
    return Response.json({ ok: true })
  }) as typeof fetch
  useApp.getState().updatePreset('alpha', { isDefault: true })
  useApp.getState().updatePreset('beta', { isDefault: true })
  useApp.getState().updatePreset('alpha', { isDefault: true })
  await saves.settled()
  expect(active).toBe('alpha')
  expect([...flags].filter(([, enabled]) => enabled).map(([id]) => id)).toEqual(['alpha'])
  expect(chatPresetId(useApp.getState(), { presetId: 'beta', presetLocked: false })).toBe('alpha')
  expect(chatPresetId(useApp.getState(), { presetId: 'beta', presetLocked: true })).toBe('beta')
  expect(chatPresetId(useApp.getState(), { presetId: 'deleted', presetLocked: true })).toBe('alpha')
})

test('a reply schema survives load and save as the one portable copy', () => {
  const schema = { name: 'rp', value: { type: 'object', properties: { reply: { type: 'string' } } }, order: ['warmup', 'reply'], show: ['reply'], join: '\n\n' }
  const wire = presetToEngine(buildDefaultPreset())
  const first = wire.prompts![0]!
  const stored = { ...wire, json_schema: schema, prompts: wire.prompts!.map((p) => (p === first ? { ...p, json_schema: { properties: { warmup: { type: 'string' } } } } : p)) }
  const preset = enginePresetToUI(stored, 'test')
  expect(preset.jsonSchema).toEqual(schema)
  expect(preset.engineExtras?.json_schema).toBeUndefined()
  expect(preset.sections.find((s) => s.id === first.identifier)?.jsonSchema).toEqual({ properties: { warmup: { type: 'string' } } })
  const saved = presetToEngine(preset)
  expect(saved.json_schema).toEqual(schema)
  expect(saved.prompts!.find((p) => p.identifier === first.identifier)?.json_schema).toEqual({ properties: { warmup: { type: 'string' } } })
  // the editor bag never holds a second copy
  const studio = saved.studio as { jsonSchema?: unknown; sections: { jsonSchema?: unknown }[] }
  expect(studio.jsonSchema).toBeUndefined()
  expect(studio.sections.some((s) => s.jsonSchema)).toBe(false)
  // switching it off removes both copies from the saved file
  const off = presetToEngine({ ...preset, jsonSchema: undefined, sections: preset.sections.map(({ jsonSchema: _j, ...s }) => s) })
  expect(off.json_schema).toBeUndefined()
  expect(off.prompts!.some((p) => p.json_schema)).toBe(false)
})
