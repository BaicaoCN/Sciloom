const { constants } = require('node:fs')
const { access, rename } = require('node:fs/promises')
const path = require('node:path')

async function fileExists(filePath) {
  try {
    await access(filePath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

module.exports = async function prepareWindowsExecutable(context) {
  if (context.electronPlatformName !== 'win32') {
    return
  }

  const source = path.join(context.appOutDir, 'electron.exe')
  const executableName = context.packager.appInfo.productFilename
  const target = path.join(context.appOutDir, `${executableName}.exe`)

  if (await fileExists(target)) {
    return
  }

  if (!(await fileExists(source))) {
    throw new Error(`Windows runtime executable is missing: ${source}`)
  }

  await rename(source, target)
}
