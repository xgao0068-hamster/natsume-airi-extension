# Public repository rules

Treat every file, commit message, branch name, PR text, and comment as published.

## Do not put these in the repository

- Data about a real person, device, or network. For example names, email addresses, user names, host names, domains, IP addresses, and local paths.
- Tokens, passwords, API keys, and private keys.
- Recorded content, for example voice, chat logs, and screenshots of a private screen.
- The persona text and the private keyword lists. They stay outside the repository.

In examples and tests, use reserved values: `example.com`, `user@example.com`, `192.0.2.0/24`, and `/home/user`.

## Commits

- The commit author email must be a GitHub noreply address.
- Do not rewrite pushed history. If private data is already pushed, stop and tell the project owner.
- A clean scan does not prove that a file has no private data. Read your diff before you push.
