// The part of Obsidian's API that this adapter uses, and the plugin's own state.
import type { ShellProfile, Snapshot } from '@potty/protocol'
import type { Appearance, Screen } from '@potty/client-core'
import type {
  Binding,
  Connection,
  ConnectOptions,
  Environment,
  Manager,
  SessionInfo,
} from '../../../packages/sidecar/src/types.ts'

type CreateEl = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options?: { text?: string; type?: string; cls?: string },
) => HTMLElementTagNameMap[K]
export type ObsidianElement = HTMLElement & {
  createEl: CreateEl
  setText(text: string): void
  empty(): void
}
export type File = { path: string; isRoot(): boolean }
export type View = {
  app: App
  leaf: Leaf
  contentEl: ObsidianElement
}
export type Leaf = {
  view: { screen?: Screen }
  setViewState(state: { type: string; active: boolean }): Promise<void>
  openFile(file: object): Promise<void>
  updateHeader?(): void
}
type MenuItem = {
  setTitle(title: string): MenuItem
  setIcon(icon: string): MenuItem
  onClick(callback: () => unknown): MenuItem
}
export type Menu = { addItem(build: (item: MenuItem) => unknown): void }
export type App = {
  vault: {
    adapter: { getBasePath(): string }
    getFileByPath(path: string): object | null
  }
  workspace: {
    getLeavesOfType(type: string): Leaf[]
    getLeaf(where: string): Leaf
    revealLeaf(leaf: Leaf): Promise<void>
    getActiveViewOfType<T>(type: new (leaf: Leaf) => T): T | null
    on(name: 'file-menu', callback: (menu: Menu, file: object) => void): object
  }
}
export type Manifest = { dir?: string }
type Control<C> = {
  setValue(value: string): C
  setDisabled(disabled: boolean): C
  onChange(callback: (value: string) => unknown): C
}
interface Dropdown extends Control<Dropdown> {
  addOption(value: string, label: string): Dropdown
}
interface TextInput extends Control<TextInput> {
  setPlaceholder(text: string): TextInput
}
type Setting = {
  setName(name: string): Setting
  setDesc(text: string): Setting
  addDropdown(build: (control: Dropdown) => unknown): Setting
  addText(build: (control: TextInput) => unknown): Setting
}
export type PluginBase = {
  app: App
  manifest: Manifest
  registerView(type: string, create: (leaf: Leaf) => object): void
  registerEvent(event: object): void
  addCommand(command: {
    id: string
    name: string
    callback: () => unknown
  }): void
  addSettingTab(tab: object): void
  loadData(): Promise<any>
  saveData(data: object): Promise<void>
}
export type Api = {
  Plugin: new (app: App, manifest: Manifest) => PluginBase
  ItemView: new (leaf: Leaf) => View
  Notice: new (message: string, duration?: number) => object
  Modal: new (app: App) => {
    contentEl: ObsidianElement
    modalEl?: HTMLElement
    onOpen: () => void
    onClose?: () => void
    open(): void
    close(): void
  }
  SuggestModal: new (app: App) => { open(): void }
  PluginSettingTab: new (
    app: App,
    plugin: PluginBase,
  ) => { containerEl: ObsidianElement }
  Setting: new (container: ObsidianElement) => Setting
  TFolder: new () => File
}

export type PluginBinding = Pick<Binding, 'directory' | 'runId'> & {
  vault: string
  plugin: string
}
export type PluginOptions = {
  binding?: PluginBinding
  guarded?: boolean
  environment?: Environment
  stateRoot?: string
  listFonts?: () => Promise<Font[] | null> | Font[] | null
}
export type ManagerOptions = Pick<
  ConnectOptions,
  'guarded' | 'environment' | 'persistent' | 'existingOnly'
>
export type Font = { family: string; nerd: boolean }
/** Dropdowns store strings. */
export type Choice =
  'fontSize' | 'cursor' | 'palette' | 'scrollback' | 'lifetime'
export type Settings = {
  shellMode: string
  shellExecutable: string
  fontFamily: string
} & Partial<Record<Choice, string>>
/** What a new pane should show. Without an ID it may resume a detached shell. */
export type OpenRequest = {
  id?: string
  fresh?: boolean
  observe?: boolean
  folder?: string
}
export type TerminalView = View & {
  closed?: boolean
  exited?: boolean
  failed?: boolean
  taking?: boolean
  readOnly?: boolean
  shellPid?: number
  sessionName?: string
  latestSnapshot?: Snapshot
  session?: Connection
  screen?: Screen
  takeControl(): Promise<void>
}
export type TerminalViewClass = new (leaf: Leaf) => TerminalView
export type ConfirmAction = (
  title: string,
  detail: string,
  label: string,
  action: (value?: string) => unknown,
  value?: string,
) => void
/** The plugin instance. Its settings and workspace modules each add a part. */
export type PottyPlugin = PluginBase & {
  binding: PluginBinding
  managerOptions: ManagerOptions
  viewType: string
  unloading: boolean
  terminals: Set<TerminalView>
  paneModal?: { close(): void }
  controller?: AbortController | null
  manager?: Manager | null
  opening?: Promise<void>
  settings: Settings
  /** Undefined while loading. Null when the system cannot list fonts. */
  fonts?: Font[] | null
  fontsReady: Promise<void>
  requests?: WeakMap<Leaf, OpenRequest>
  getManager?: {
    (existingOnly?: false): Manager
    (existingOnly: boolean): Manager | undefined
  }
  confirmAction?: ConfirmAction
  appearance?(): Appearance
  getFontFamily?(): string
  getShellProfile?(): ShellProfile
}
export type { SessionInfo }
