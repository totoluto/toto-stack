---
"toto-stack": patch
"create-toto-app": patch
---

Fix two notification channel bugs: personal channels refused every IPv4 address (the IPv4-mapped IPv6 range in the local-network check matched all IPv4 hosts, so Discord, Slack, Telegram and ntfy.sh answered "not a public address"), and on MariaDB 11.8 a channel getting several notifications at once lost its delivery status ("Record has changed since last read").
