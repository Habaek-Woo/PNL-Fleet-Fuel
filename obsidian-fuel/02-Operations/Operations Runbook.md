# Operations Runbook

## First checks
- Review the latest status in `README.md`.
- Check whether the pipeline is currently running.
- Verify whether the stale alarm is active.
- Confirm whether recent reports are being parsed successfully.

## Deployment
### Frontend
```bash
npx serve -l 5000 .
```

### Edge functions
```bash
npx supabase functions deploy telegram-webhook --project-ref strnxevodpylqjpbpwsw
```

## Common issues
### Fleet silent alarm
- Check the scheduled task.
- Re-run raw-to-daily parsing.
- Confirm the office machine is online.

### Parser issues
- Review `supabase/functions/_shared/parser.js`.
- Add a targeted self-test before changing logic.
- Re-deploy the webhook after changing shared parser behavior.

### Secret or auth issues
- Check Supabase secrets.
- Confirm the project is not paused.
- Validate the app metadata roles.

## Checklist before handoff
- README is current.
- No secret values are committed.
- Runbook covers deployment and troubleshooting.
- Key hotspots are linked and searchable.
