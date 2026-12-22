# Make taking an account back end everything a session left behind

Branch: `fix/account-recovery-cleanup`

A password reset or a new email address now also forgets push devices, spends
every link already mailed and holds cloud backups until their owner turns them
on again. The first proof of an address removes backups, push devices and payout
details with the credentials. An Apple link in progress ends with the session
that began it, and a password change stops an email change still waiting.
