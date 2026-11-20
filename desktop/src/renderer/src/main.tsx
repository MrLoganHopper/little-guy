import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Preview } from './Preview'
import './styles.css'

const isPreview = new URLSearchParams(location.search).has('preview')
document.documentElement.classList.toggle('is-preview', isPreview)
createRoot(document.getElementById('root')!).render(isPreview ? <Preview /> : <App />)
