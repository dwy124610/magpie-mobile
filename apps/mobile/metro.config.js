const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const getTransformOptions = config.transformer.getTransformOptions;

config.transformer.getTransformOptions = async (entries, request, getDependencies) => {
  const options = await getTransformOptions(entries, request, getDependencies);
  if (request.platform !== 'android' || request.dev) return options;
  return { ...options, transform: { ...options.transform, inlineRequires: true } };
};

module.exports = config;
