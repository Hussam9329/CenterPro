# Open drives are private to each corrector

Enforced in `src/server/projection.ts`, for employees of the correction department without the audit-review permission:

- Open drive: only their own evaluation rows, for closed exams. No colleague list, names, numbers or rankings. The audit log, if they may read it, is filtered the same way.
- Season: points, rank, position, attendance days and averages count archived drives only, up to the closing date of the last one. Before the first archived drive the season is empty and the pages say so.
- Archived drives: unchanged, full leaderboards.

Auditors and administrators receive what they did before. An auditor's page still shows the open drive's exam and drive rankings, and an employee who both corrects and audits still sees open standings.
