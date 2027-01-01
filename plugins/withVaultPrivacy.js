const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withEntitlementsPlist,
} = require('expo/config-plugins');

/**
 * Custom Expo Config Plugin enforcing Doc Vault privacy & backup-exclusion rules (ADR-0001, ADR-0004):
 * - Android: allowBackup="false" + data_extraction_rules.xml excluding cloud-backup AND device-transfer
 *   across root, file, database, sharedpref, and external domains (API 31+).
 * - iOS: Default Data Protection Class C (NSFileProtectionCompleteUntilFirstUserAuthentication) so
 *   encrypted Vault files remain accessible to cold-launched BGProcessingTask jobs while locked.
 */
const DATA_EXTRACTION_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" path="." />
        <exclude domain="file" path="." />
        <exclude domain="database" path="." />
        <exclude domain="sharedpref" path="." />
        <exclude domain="external" path="." />
    </device-transfer>
</data-extraction-rules>
`;

const FULL_BACKUP_CONTENT_XML = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
</full-backup-content>
`;

function withVaultPrivacy(config) {
  // 1. AndroidManifest.xml attributes
  config = withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (app && app.$) {
      app.$['android:allowBackup'] = 'false';
      app.$['android:fullBackupContent'] = '@xml/full_backup_content';
      app.$['android:dataExtractionRules'] = '@xml/data_extraction_rules';
    }
    return cfg;
  });

  // 2. Write Android res/xml/*.xml rules
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const xmlDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'xml'
      );
      await fs.promises.mkdir(xmlDir, { recursive: true });
      await fs.promises.writeFile(
        path.join(xmlDir, 'data_extraction_rules.xml'),
        DATA_EXTRACTION_RULES_XML,
        'utf8'
      );
      await fs.promises.writeFile(
        path.join(xmlDir, 'full_backup_content.xml'),
        FULL_BACKUP_CONTENT_XML,
        'utf8'
      );
      return cfg;
    },
  ]);

  // 3. iOS Data Protection Class C (allows BGProcessingTask while screen locked)
  config = withEntitlementsPlist(config, (cfg) => {
    cfg.modResults['com.apple.developer.default-data-protection'] =
      'NSFileProtectionCompleteUntilFirstUserAuthentication';
    return cfg;
  });

  return config;
}

module.exports = withVaultPrivacy;
