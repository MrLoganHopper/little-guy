/// <reference types="vite/client" />
import type { LittleGuyApi } from '@shared/ipc'

declare global {
  interface Window {
    littleGuy: LittleGuyApi
  }
}

export {}
