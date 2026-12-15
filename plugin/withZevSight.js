'use strict';
// Expo config plugin: uploads the Hermes source maps of release builds to
// ZevSight, so crash stacks show your code. In app.json:
//   "plugins": ["@zevsight/react-native"]
// and set ZEVSIGHT_INGEST_KEY (an ingest token, zsi_…) as an EAS secret.

const MARK = '# @zevsight/react-native';
const IOS_PHASE = 'Bundle React Native code and images';
const RESOLVE = `"$NODE_BINARY" --print "require.resolve('@zevsight/react-native/scripts/upload-sourcemap.js')"`;

/** The iOS bundle phase with the composed Hermes map turned on and uploaded after the bundle is built. */
function withIosUpload(script) {
  if (script.includes(MARK)) return script;
  const head = `${MARK}: emit the source map\nexport SOURCEMAP_FILE="\${SOURCEMAP_FILE:-$DERIVED_FILE_DIR/main.jsbundle.map}"\n`;
  const tail =
    `\n${MARK}: upload the source map\n` +
    `ZS_STATUS=$?\n` +
    `if [ $ZS_STATUS -eq 0 ]; then\n` +
    `  "$NODE_BINARY" "$(${RESOLVE})" --platform ios --file main.jsbundle --map "$SOURCEMAP_FILE" --plist "$SRCROOT/$INFOPLIST_FILE" || ZS_STATUS=$?\n` +
    `fi\n` +
    `exit $ZS_STATUS\n`;
  return head + script.replace(/\s*$/, '') + tail;
}

const GRADLE_LINE =
  `apply from: new File(["node", "--print", "require.resolve('@zevsight/react-native/zevsight.gradle')"].execute(null, rootDir).text.trim()) ${'//'} @zevsight/react-native`;

/** android/app/build.gradle with zevsight.gradle applied. */
function withGradleUpload(gradle) {
  if (gradle.includes('@zevsight/react-native/zevsight.gradle')) return gradle;
  return gradle.replace(/\s*$/, '') + '\n\n' + GRADLE_LINE + '\n';
}

function withZevSight(config, props = {}) {
  if (props.sourceMaps === false) return config;
  const { withXcodeProject, withAppBuildGradle, WarningAggregator } = require('expo/config-plugins');
  config = withXcodeProject(config, (c) => {
    const phase = c.modResults.pbxItemByComment(IOS_PHASE, 'PBXShellScriptBuildPhase');
    if (!phase || typeof phase.shellScript !== 'string') {
      WarningAggregator.addWarningIOS('@zevsight/react-native', `"${IOS_PHASE}" build phase not found; iOS source maps will not be uploaded.`);
      return c;
    }
    phase.shellScript = JSON.stringify(withIosUpload(JSON.parse(phase.shellScript)));
    return c;
  });
  config = withAppBuildGradle(config, (c) => {
    if (c.modResults.language !== 'groovy') {
      WarningAggregator.addWarningAndroid('@zevsight/react-native', 'android/app/build.gradle is not Groovy; Android source maps will not be uploaded.');
      return c;
    }
    c.modResults.contents = withGradleUpload(c.modResults.contents);
    return c;
  });
  return config;
}

module.exports = withZevSight;
module.exports.withIosUpload = withIosUpload;
module.exports.withGradleUpload = withGradleUpload;
