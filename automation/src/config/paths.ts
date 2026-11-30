import path from 'path';

export const ROOT = path.resolve(__dirname, '../..');
export const ADMIN_STATE = path.join(ROOT, '.auth', 'admin.json');
export const ORG_STATE = path.join(ROOT, '.auth', 'org.json');
export const REPORTS_DIR = path.join(ROOT, 'reports');
export const ORG_B_STATE = path.join(ROOT, '.auth', 'org-b.json');
