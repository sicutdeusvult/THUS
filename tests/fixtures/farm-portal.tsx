// In-memory test entry. The real component mounts its own providers.
import { createRoot } from 'react-dom/client'
import { FarmWallet } from '../../src/components/FarmWallet'

createRoot(document.getElementById('root')!).render(<FarmWallet minSlot={480000000} />)
