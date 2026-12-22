/** 产品名唯一来源。改名只改这里 + package.json 的 productName/appId/artifactName。 */
export const PRODUCT_NAME = 'Kura';
export const PRODUCT_TITLE = PRODUCT_NAME;
export const LEGACY_PRODUCT_NAME = 'SkillVault';
/** 备份目录/文件后缀（新），旧后缀仍需识别以免被扫描误报 */
export const BACKUP_SUFFIX = '.kura-backup';
export const LEGACY_BACKUP_SUFFIX = '.skillvault-backup';
export function isBackupName(name: string): boolean {
  return new RegExp(`(${BACKUP_SUFFIX}|${LEGACY_BACKUP_SUFFIX})-\\d+$`).test(name) || /\.tmp-[\w-]+$/.test(name);
}
