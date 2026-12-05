## Agent skills

### Issue tracker

Local markdown files in `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`CONTEXT.md` and `docs/adr/`). See `docs/agents/domain.md`.

## Browser Automation & Testing

- For browser automation and verification, NEVER use managed clean Chromium.
- Always use Brave Origin (`/usr/bin/brave-origin`) with the authenticated profile (`/home/sw/.config/BraveSoftware/Brave-Origin`).
