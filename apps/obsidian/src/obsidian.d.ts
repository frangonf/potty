/** Obsidian provides this module at run time. */
declare module 'obsidian' {
  type Api = import('./types.ts').Api
  export const Plugin: Api['Plugin']
  export const ItemView: Api['ItemView']
  export const Notice: Api['Notice']
  export const Modal: Api['Modal']
  export const SuggestModal: Api['SuggestModal']
  export const PluginSettingTab: Api['PluginSettingTab']
  export const Setting: Api['Setting']
  export const TFolder: Api['TFolder']
}
