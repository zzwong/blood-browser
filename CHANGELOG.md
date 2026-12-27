# Changelog

All notable changes to Blood Browser are documented in this file.

## Unreleased

### Changed

- Made reading and iterating `classList` faster by reusing the element's class tokens.
- Updated the website header and Context.dev links, including a GitHub link and
  a link-preview image.
- Sped up `querySelectorAll('#id')` when an ID is unique or missing.
- Moved the install and `npx` commands earlier in the website command-line
  sample.
- Made `Array.prototype.copyWithin` faster on ordinary arrays, including ones with holes.
- Added Databuddy visit counting to the published site.
- Reduced memory use when `TypedArray.set` copies between views of the same type and buffer.
- Improved the pull request template's proof prompt.
- Sped up `indexOf`, `lastIndexOf` and `includes` on byte arrays.

### Added

- GitHub community files: issue forms for bugs, features, and site
  compatibility; a Contributor Covenant Code of Conduct; CODEOWNERS;
  Dependabot configuration; and CI checks for repository metadata and the web
  app.

The repository's earlier history does not provide a maintained changelog. See
[GitHub releases](https://github.com/context-dot-dev/blood-browser/releases)
and the commit history for published changes.
