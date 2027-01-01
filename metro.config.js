const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Ensure .docvault binary archive imports/assets aren't misparsed if referenced
config.resolver.assetExts = config.resolver.assetExts || [];
if (!config.resolver.assetExts.includes('docvault')) {
  config.resolver.assetExts.push('docvault');
}

module.exports = config;
