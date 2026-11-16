import type { KnowmateApi } from '../shared/ipc'

declare global {
  interface Window {
    knowmate: KnowmateApi
  }
}

export {}
