// BT110: `config` is removed. The owner's settings are read and kept where they were; what remains here is the summary of what
// was done, read from the records.
import { BountyRefused } from './errors.js';
import { listRecords } from './record.js';
import { hitPlace } from './scan.js';

export function renderSummary(repoRoot: string, since?: string): string {
  let from = '';
  if (since !== undefined) {
    if (!Number.isFinite(Date.parse(since))) throw new BountyRefused('summary-time-invalid', `--since ${since} is not a readable time; next: pass an ISO time to --since`);
    from = new Date(since).toISOString();
  }
  const posted: string[] = [], merged: string[] = [], closed: string[] = [], findings: string[] = [];
  for (const entry of listRecords(repoRoot)) {
    const record = entry.record;
    if (record === null) continue;
    for (const event of record.events) {
      if (event.at < from) continue;
      if (event.stage === 'posted') posted.push(`${record.id} at ${event.at} (${event.destination ?? 'unspecified destination'})`);
      else if (event.stage === 'applied') merged.push(`${record.id} at ${event.at} (merge ${event.merge ?? 'unnamed'})`);
      else if (['rejected', 'withdrawn', 'undone'].includes(event.stage)) closed.push(`${record.id} ${event.stage} at ${event.at}`);
    }
    // Scan findings are standing facts, not events — a settled one carries no
    // time of its own, so every finding on the record is reported, whatever
    // --since says about the events around it.
    for (const finding of record.scanFindings ?? []) {
      for (const hit of finding.hits) findings.push(`${record.id}: ${hitPlace(hit)} (${hit.rule}) — ${finding.settled ?? 'flagged — unsettled'}`);
    }
  }
  return [`what was done since ${since === undefined ? 'the beginning' : from}: facts from the record`, `  bounties posted: ${posted.length}: ${posted.join('; ')}`, `  solutions merged: ${merged.length}: ${merged.join('; ')}`, `  bounties closed with none: ${closed.length}: ${closed.join('; ')}`, `  scan findings: ${findings.length}: ${findings.join('; ')}`, ].join('\n');
}
