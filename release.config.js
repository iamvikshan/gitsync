module.exports = {
  branches: ['main'],
  plugins: [
    [
      '@semantic-release/commit-analyzer',
      {
        preset: 'conventionalcommits',
      },
    ],

    [
      '@semantic-release/release-notes-generator',
      {
        preset: 'conventionalcommits',
        presetConfig: {
          types: [
            { type: 'feat', section: 'Features', effect: 'bump' },
            { type: 'fix', section: 'Bug Fixes', effect: 'bump' },
            {
              type: 'perf',
              section: 'Performance Improvements',
              effect: 'bump',
            },
            { type: 'revert', section: 'Reverts', effect: 'bump' },
            { type: 'docs', section: 'Documentation', effect: 'changelog' },
            {
              type: 'refactor',
              section: 'Code Refactoring',
              effect: 'changelog',
            },
            { type: 'test', section: 'Tests', effect: 'changelog' },
            { type: 'build', section: 'Build System', effect: 'changelog' },
            { type: 'ci', section: 'CI/CD', effect: 'changelog' },
            { type: 'chore', section: 'Miscellaneous', effect: 'hidden' },
            { type: 'style', section: 'Styles', effect: 'hidden' },
          ],
        },
      },
    ],

    [
      '@semantic-release/changelog',
      {
        changelogTitle:
          '# Changelog\n\nAll notable changes to this project will be documented in this file.\n',
      },
    ],

    [
      '@semantic-release/github',
      {
        successComment:
          "This ${issue.pull_request ? 'PR is included' : 'issue has been resolved'} in version ${nextRelease.version} and published to GitHub Marketplace",
        failTitle: 'The release failed',
        failComment:
          'The release from branch ${branch.name} failed to publish.',
        labels: ['released'],
      },
    ],

    [
      '@semantic-release/exec',
      {
        prepareCmd: [
          // Update README.md version references
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' README.md",
          // Update documentation version references
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' docs/TROUBLESHOOTING.md",
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' docs/EXAMPLES.md",
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' docs/CONFIGURATION.md",
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' docs/README.md",
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' docs/SDK.md",
          // Update workflow version reference
          "sed -i 's|iamvikshan/gitsync@v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|iamvikshan/gitsync@v${nextRelease.version}|g' .github/workflows/sync.yml",
          // Update action version references in documentation
          "sed -i 's|\\*\\*Action Version:\\*\\* v[0-9]\\+\\.[0-9]\\+\\.[0-9]\\+|**Action Version:** v${nextRelease.version}|g' docs/TROUBLESHOOTING.md",
          // Update package.json version
          'npm version ${nextRelease.version} --no-git-tag-version',
        ].join(' && '),
      },
    ],

    [
      '@semantic-release/git',
      {
        assets: [
          'package.json',
          'CHANGELOG.md',
          'README.md',
          'docs/TROUBLESHOOTING.md',
          'docs/EXAMPLES.md',
          'docs/CONFIGURATION.md',
          'docs/README.md',
          'docs/SDK.md',
          '.github/workflows/sync.yml',
        ],
        message:
          'chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
      },
    ],
  ],
}
