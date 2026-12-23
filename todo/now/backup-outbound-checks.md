# Cloud backup checks every address it dials, and restores only backup files

Branch: `harden/backup-outbound-checks`

A virtual-hosted S3 bucket's own host name is checked like the endpoint, the
address handed to rclone is the one that was checked, and a restore download is
passed on only when it is an age file.
