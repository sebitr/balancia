# A cloud backup no longer asks you to reconnect because of a random ID in an error

Merged: 2026-12-27 in #669

A storage server's request ID that happened to contain "2FA" was read as a
two-factor prompt, so a missing bucket or a short outage could stop the backups
until their owner reconnected a connection that worked.
