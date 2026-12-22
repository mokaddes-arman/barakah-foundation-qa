import fs from 'fs';
import os from 'os';
import path from 'path';

export const ROOT = path.resolve(__dirname, '../..');
export const ADMIN_STATE = path.join(ROOT, '.auth', 'admin.json');
export const ORG_STATE = path.join(ROOT, '.auth', 'org.json');
export const REPORTS_DIR = path.join(ROOT, 'reports');
export const ORG_B_STATE = path.join(ROOT, '.auth', 'org-b.json');
/** Verified QA donor (D-35390, verified by the owner 2026-12-08). Empty state if its sign-in failed. */
export const DONOR_STATE = path.join(ROOT, '.auth', 'donor.json');
/**
 * Files that must survive from one run to the next (1-hour-old email links for the expiry cases, donor-payments gifts still to
 * refund). Default: the machine's temp folder. CI sets QA_CARRY_DIR to automation/.carry and keeps it between runs with
 * actions/cache, because every GitHub runner starts empty.
 */
export const CARRY_DIR = process.env.QA_CARRY_DIR ? path.resolve(process.env.QA_CARRY_DIR) : os.tmpdir();
fs.mkdirSync(CARRY_DIR, { recursive: true }); // a fresh checkout has no automation/.carry: every save failed with ENOENT (2026-12-16)
