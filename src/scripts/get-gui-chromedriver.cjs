const fs = require('node:fs');
const path = require('node:path');

// VS Code ships its exact Chromium version in the application notices.
// ExTester's online lookup can be rate limited before any GUI suite starts.
function chromiumVersion(notices) {
    return /^chromium(?: version)?[ \t]+(\d+\.\d+\.\d+\.\d+)(?=[ \t\r]|$)/im.exec(notices)?.[1];
}

async function installDriver(storage, codeVersion) {
    const { ExTester } = require('vscode-extension-tester');
    const { CodeUtil } = require('vscode-extension-tester/out/util/codeUtil');
    const { DriverUtil } = require('vscode-extension-tester/out/util/driverUtil');
    const codeFolder = new CodeUtil(storage).getCodeFolder();
    const resources = process.platform === 'darwin' ? 'Contents/Resources' : 'resources';
    const notices = path.join(codeFolder, resources, 'app', 'ThirdPartyNotices.txt');
    const version = fs.existsSync(notices) && chromiumVersion(fs.readFileSync(notices, 'utf8'));
    if (version) {
        console.log(`Using Chromium ${version} from the downloaded VS Code build.`);
        return new DriverUtil(storage).downloadChromeDriverForChromiumVersion(version);
    }
    return new ExTester(storage).downloadChromeDriver(codeVersion);
}

if (require.main === module) {
    installDriver(process.argv[2], process.argv[3]).catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}

module.exports = { chromiumVersion };
