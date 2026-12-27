# Sign the iPhone app in through the browser, where saved passwords and passkeys already work

Branch: `feat/app-browser-sign-in`

An app can use saved passwords and passkeys only for the domains it was signed
with, so on a self-hosted server the iPhone app finds neither. It opens the
server's own sign-in page instead and is handed a single-use code, bound to a
secret it kept. Sign in with Apple now returns to where signing in was started
from, which this needed and connecting an AI assistant lacked. See
`docs/mobile-api.md`, _Signing in through the browser_.
