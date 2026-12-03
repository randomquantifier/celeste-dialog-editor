// GitHub Actions exports an empty string for an unavailable signing secret.
// electron-builder treats an empty CSC_LINK as a path rather than an absent link.
if (process.env.CSC_LINK === '') delete process.env.CSC_LINK;

const developerId = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

module.exports = {
  appId: 'io.github.randomquantifier.celeste-dialog-editor',
  productName: 'Celeste Dialogue Editor',
  directories: {buildResources: 'build-resources', output: 'release'},
  files: ['dist/**/*', 'THIRD-PARTY-NOTICES.md'],
  asar: true,
  artifactName: 'Celeste-Dialogue-Editor-${version}-${os}-${arch}.${ext}',
  npmRebuild: false,
  mac: {
    icon: 'build-resources/icon.icns',
    category: 'public.app-category.developer-tools',
    target: [{target: 'dmg', arch: ['arm64', 'x64']}],
    ...(developerId ? {} : {identity: '-', hardenedRuntime: false}),
  },
  win: {
    target: [{target: 'nsis', arch: ['x64']}],
    icon: 'build-resources/icon.ico',
  },
  // AppImage expands its arch macro to x86_64. Our Linux target is x64 only.
  appImage: {artifactName: 'Celeste-Dialogue-Editor-${version}-linux-x64.${ext}'},
  linux: {
    target: [{target: 'AppImage', arch: ['x64']}],
    category: 'Development',
    icon: 'assets/app-icon.png',
  },
};
