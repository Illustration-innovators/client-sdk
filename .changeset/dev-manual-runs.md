---
"@illustrata/client-sdk": patch
---

A manual run of the Dev workflow no longer cancels a push's verify and build jobs on the same branch and tool: `publish-release.yml` keeps separate cancellation groups for pushes and manual runs. Dev publishes still share one queue, and the Dev publish job now publishes only when its commit is still the head of its branch; an overtaken run, or one whose branch was deleted, ends green with the notice "Dev build not published". `main` and `preview/<channel>` runs behave as before.
