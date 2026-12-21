const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');

function loadPersistentData() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return { reports: [], adminThreads: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      adminThreads: parsed.adminThreads && typeof parsed.adminThreads === 'object' ? parsed.adminThreads : {}
    };
  } catch {
    return { reports: [], adminThreads: {} };
  }
}

function savePersistentData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch {}
}

module.exports = {
  loadPersistentData,
  savePersistentData
};
