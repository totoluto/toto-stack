---
"toto-stack": patch
"create-toto-app": patch
---

Fix personal notification channels refusing every IPv4 address: the IPv4-mapped IPv6 range in the local-network check matched all IPv4 hosts, so Discord, Slack, Telegram, ntfy.sh and other public services answered "not a public address".
