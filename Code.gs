/**
 * Planit — Google Apps Script Backend (Code.gs)
 * Koppelt de Planit Examenplanner (index.html) aan een Google Spreadsheet.
 */

const SHEET_DATA = 'PlanitData';
const SHEET_LOG = 'Logboek';

/**
 * Opent de web-app wanneer je de gedeployde Web App URL bezoekt.
 */
function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Planit — Examenplanner')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}

/**
 * Zorgt ervoor dat de benodigde tabbladen en kopteksten in de gekoppelde Spreadsheet bestaan.
 */
function ensureSheetsExist_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Geen actieve Google Spreadsheet gekoppeld aan dit Apps Script-project.');
  }

  // Tabblad 1: PlanitData (slaat per gebruiker het profiel, vakken, voltooide taken en vrije dagen op)
  let dataSheet = ss.getSheetByName(SHEET_DATA);
  if (!dataSheet) {
    dataSheet = ss.insertSheet(SHEET_DATA);
    dataSheet.appendRow([
      'Contact_ID',
      'Naam',
      'Notificaties',
      'Herinneringstijd',
      'MaxUrenPerDag',
      'HerplanModus',
      'Vakken_JSON',
      'VoltooideTaken_JSON',
      'VoltooideDatums_JSON',
      'GeblokkeerdeMomenten_JSON',
      'LaatstBijgewerkt'
    ]);
    dataSheet.getRange('A1:K1').setFontWeight('bold').setBackground('#f3ece1');
    dataSheet.setFrozenRows(1);
  }

  // Tabblad 2: Logboek (overzichtelijk leesbaar overzicht voor in de spreadsheet zelf)
  let logSheet = ss.getSheetByName(SHEET_LOG);
  if (!logSheet) {
    logSheet = ss.insertSheet(SHEET_LOG);
    logSheet.appendRow(['Tijdstip', 'Leerling', 'Contact', 'Actie', 'Aantal Vakken', 'Aantal Afgevinkt']);
    logSheet.getRange('A1:F1').setFontWeight('bold').setBackground('#f3ece1');
    logSheet.setFrozenRows(1);
  }

  return { ss, dataSheet, logSheet };
}

/**
 * Laadt de opgeslagen gegevens van een leerling op basis van e-mail of 06-nummer (Contact_ID).
 * Wordt aangeroepen vanuit index.html via google.script.run.loadPlanitData(contactId).
 */
function loadPlanitData(contactId) {
  try {
    const { dataSheet } = ensureSheetsExist_();
    const cleanId = String(contactId || '').trim().toLowerCase();
    const lastRow = dataSheet.getLastRow();

    if (lastRow < 2) {
      return { success: true, found: false, data: null };
    }

    const rows = dataSheet.getRange(2, 1, lastRow - 1, 11).getValues();
    let matchedRow = null;
    if (cleanId) {
      matchedRow = rows.find(r => String(r[0]).trim().toLowerCase() === cleanId) || null;
    } else {
      matchedRow = rows[rows.length - 1];
    }

    if (!matchedRow) {
      return { success: true, found: false, data: null };
    }

    return {
      success: true,
      found: true,
      data: {
        userProfile: {
          contact: String(matchedRow[0] || ''),
          name: String(matchedRow[1] || 'Student'),
          notifications: matchedRow[2] === true || String(matchedRow[2]).toUpperCase() === 'TRUE',
          reminderTime: String(matchedRow[3] || '16:00')
        },
        maxHours: Number(matchedRow[4]) || 3,
        autoRescheduleMode: String(matchedRow[5] || 'spread'),
        subjects: safeJsonParse_(matchedRow[6], []),
        completedTasks: safeJsonParse_(matchedRow[7], []),
        completedTaskDates: safeJsonParse_(matchedRow[8], {}),
        blockedSlots: safeJsonParse_(matchedRow[9], []),
        updatedAt: String(matchedRow[10] || '')
      }
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Slaat alle gegevens van de leerling op in de Google Spreadsheet (nieuwe rij of update bestaande rij).
 * Wordt aangeroepen vanuit index.html via google.script.run.savePlanitData(payload).
 */
function savePlanitData(payload) {
  try {
    const { dataSheet, logSheet } = ensureSheetsExist_();
    const profile = payload.userProfile || {};
    const contactKey = String(profile.contact || profile.name || 'standaard').trim();
    const cleanKey = contactKey.toLowerCase();
    const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm:ss');

    const rowValues = [
      contactKey,
      String(profile.name || 'Student'),
      Boolean(profile.notifications),
      String(profile.reminderTime || '16:00'),
      Number(payload.maxHours) || 3,
      String(payload.autoRescheduleMode || 'spread'),
      JSON.stringify(payload.subjects || []),
      JSON.stringify(payload.completedTasks || []),
      JSON.stringify(payload.completedTaskDates || {}),
      JSON.stringify(payload.blockedSlots || []),
      nowStr
    ];

    const lastRow = dataSheet.getLastRow();
    let targetRowIndex = -1;

    if (lastRow >= 2) {
      const ids = dataSheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0]).trim().toLowerCase() === cleanKey) {
          targetRowIndex = i + 2;
          break;
        }
      }
    }

    if (targetRowIndex > 0) {
      dataSheet.getRange(targetRowIndex, 1, 1, 11).setValues([rowValues]);
    } else {
      dataSheet.appendRow(rowValues);
    }

    // Voeg ook een leesbare regel toe aan het Logboek-tabblad
    logSheet.appendRow([
      nowStr,
      String(profile.name || 'Student'),
      contactKey,
      String(payload.action || 'Planning opgeslagen'),
      (payload.subjects || []).length,
      (payload.completedTasks || []).length
    ]);

    return { success: true, savedAt: nowStr };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Verwijdert alle vakken, taken en vrije momenten van een leerling in de Spreadsheet
 * nadat de leerling dit in de prullenbak-melding heeft bevestigd.
 */
function clearPlanitData(contactId, studentName) {
  try {
    const { dataSheet, logSheet } = ensureSheetsExist_();
    const contactKey = String(contactId || studentName || 'standaard').trim();
    const cleanKey = contactKey.toLowerCase();
    const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm:ss');

    const lastRow = dataSheet.getLastRow();
    if (lastRow >= 2) {
      const rows = dataSheet.getRange(2, 1, lastRow - 1, 11).getValues();
      for (let i = 0; i < rows.length; i++) {
        if (String(rows[i][0]).trim().toLowerCase() === cleanKey) {
          const targetRow = i + 2;
          // Maak vakken, afgevinkte taken en geblokkeerde momenten leeg in de rij
          dataSheet.getRange(targetRow, 7, 1, 5).setValues([[
            '[]',
            '[]',
            '{}',
            '[]',
            nowStr
          ]]);
          break;
        }
      }
    }

    logSheet.appendRow([
      nowStr,
      String(studentName || 'Student'),
      contactKey,
      'Alle gegevens gewist via prullenbakknop',
      0,
      0
    ]);

    return { success: true, clearedAt: nowStr };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Hulpfunctie om JSON veilig te parsen vanuit een spreadsheetcel.
 */
function safeJsonParse_(val, fallback) {
  try {
    if (!val) return fallback;
    return JSON.parse(String(val));
  } catch (e) {
    return fallback;
  }
}
