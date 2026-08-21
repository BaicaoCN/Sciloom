import { createRoot } from 'react-dom/client'
import { App, type WindowMode } from './App'
import './styles.css'

const params = new URLSearchParams(window.location.search)
const windowKind = params.get('window')
const mode: WindowMode | undefined = windowKind === 'reader'
  ? { kind: 'reader', recordType: params.get('recordType') ?? '', familyId: params.get('familyId') ?? '', version: params.get('version') ?? '' }
  : windowKind === 'draft'
    ? { kind: 'draft', draftId: params.get('draftId') ?? '' }
    : undefined

createRoot(document.getElementById('root')!).render(<App mode={mode} />)
