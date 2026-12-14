# A signed-in reader is never shown the homepage or the sign-up screens

Branch: `fix/signed-in-homepage`

The service worker kept the signed-out homepage and `/register` in the page
cache and served them whenever the server took over five seconds, to people who
had signed in since. Those screens are now network-only
(`src/lib/pwa/signed-out-pages.ts`); the server already sent `no-store`.
