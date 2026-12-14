# Refuse site-local, 6to4 and Teredo addresses as internal

Branch: `fix/refuse-site-local-and-6to4`

`internal-hosts.ts` read mapped, compatible and NAT64 forms but let `fec0::/10`
(deprecated site-local), `2002::/16` (6to4, which wraps an IPv4 address such as
127.0.0.1 or 169.254.169.254) and `2001::/32` (Teredo) through. All three are
now internal, and the metadata check reads the IPv4 address inside 6to4 and
Teredo so the backup "allow private endpoints" mode cannot let it by.
