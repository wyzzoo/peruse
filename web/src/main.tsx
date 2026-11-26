import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { openStorage } from './draft.ts'
import { adoptToken } from './chat/token.ts'

// peruse 启动时把访问令牌放在地址的 #t= 片段里；先接下它再渲染，之后的提问才有权限。
adoptToken(window.location, openStorage(() => window.sessionStorage), (url) => {
  window.history.replaceState(window.history.state, '', url)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
