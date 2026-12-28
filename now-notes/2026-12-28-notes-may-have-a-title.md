# A session note may have a title and give its reason

Status: The job that files session notes into this page now accepts a note with a title, and one that gives a reason after "holds." on its North Star line. The check that this job runs on each note is a byte for byte copy of `scripts/closeout/check.mjs` in ai-harness, the repository that holds the rules these projects share, as repaired on 28 December. ai-harness no longer delivers to this repository, so the copy was made here. The one note that failed on main here, on 14 December, would still be refused, because its North Star line said neither "holds." nor that a recalibration was proposed. No tool, stage or app code changed.
Changed: Notes in other repositories were refused only for having a title or for giving a reason, and this repository ran the same old check, so it now runs the repaired one.
Next: Compare the live list time with the 3.0 s average it had before 2026-12-27.

North Star check (2026-12-28): holds. This repairs how notes are filed, and the number is still not measured.
