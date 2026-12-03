---
"@illustrata/client-sdk": minor
---

Remove the `create-client-ui` command and its starter files (`templates/client-ui/`).
This removes a published bin: `npx -p @illustrata/client-sdk create-client-ui`
no longer works. New client UI repositories start from the GitHub template
repository `Illustration-innovators/client-ui-template` instead ("Use this
template", then `npm install` and `npm run init`); `docs/CLIENT_REPO_SETUP.md`
is rewritten around it and still covers converting an existing repository and
adopting `client-ci.yml`. Existing client repositories are unaffected: they
never depended on the bin at runtime, and the runtime, builder and release bytes
are unchanged.
