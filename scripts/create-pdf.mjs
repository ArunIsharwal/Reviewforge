import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';

const outputPath = path.resolve('ReviewForge_Enterprise_Report.pdf');
const brainPath = 'C:\\Users\\HP\\.gemini\\antigravity\\brain\\c072d690-d6b5-4203-aa1c-91e654bd3b5a\\ReviewForge_Enterprise_Report.pdf';

const doc = new PDFDocument({
  size: 'A4',
  margins: { top: 40, bottom: 45, left: 45, right: 45 },
  bufferPages: true,
});

const writeStream = fs.createWriteStream(outputPath);
doc.pipe(writeStream);

// Styling helpers
const primary = '#17251F';
const accent = '#3B7A24';
const textDark = '#1A202C';
const textMuted = '#4A5568';
const borderCol = '#E2E8F0';

function drawHeaderBanner() {
  const startY = doc.y;
  doc.rect(45, startY, 505, 88).fill(primary);

  doc.fillColor('#FFFFFF').fontSize(18).font('Helvetica-Bold').text('ReviewForge', 60, startY + 12);
  doc.fillColor('#C8ED78').fontSize(9.5).font('Helvetica-Bold').text('Enterprise AI Performance Intelligence & Review Orchestration', 60, startY + 34);

  doc.fillColor('#E2E8F0').fontSize(7.8).font('Helvetica').text('Live Platform: https://reviewforge-five.vercel.app  •  Backend: https://reviewforge-tql1.onrender.com/api/v1', 60, startY + 52);
  doc.fillColor('#CBD5E0').fontSize(7.5).font('Helvetica').text('Database: MongoDB Atlas Enterprise  •  AI Engine: Google Gemini LLM with Multi-Source Evidence Grounding', 60, startY + 66);

  doc.y = startY + 102;
}

function sectionTitle(title) {
  if (doc.y > 720) doc.addPage();
  doc.moveDown(0.6);
  doc.fillColor(primary).fontSize(12).font('Helvetica-Bold').text(title);
  doc.strokeColor(accent).lineWidth(1.5).moveTo(45, doc.y + 2).lineTo(550, doc.y + 2).stroke();
  doc.moveDown(0.6);
}

function subHeading(title) {
  doc.fillColor(accent).fontSize(9.5).font('Helvetica-Bold').text(title);
  doc.moveDown(0.2);
}

function paragraph(text) {
  doc.fillColor(textDark).fontSize(8.5).font('Helvetica').text(text, { lineGap: 2 });
  doc.moveDown(0.4);
}

function bullet(title, text) {
  doc.fillColor(primary).fontSize(8.5).font('Helvetica-Bold').text(`• ${title}: `, { continued: true });
  doc.fillColor(textDark).font('Helvetica').text(text, { lineGap: 1.5 });
  doc.moveDown(0.25);
}

function stepBox(stepNum, title, role, email, password, instructions) {
  if (doc.y > 670) doc.addPage();

  const startY = doc.y;
  doc.fillColor(primary).fontSize(10).font('Helvetica-Bold').text(`${stepNum}: ${title} `);
  
  // Credentials pill
  doc.fillColor('#2C5E1A').fontSize(7.8).font('Helvetica-Bold').text(`[ROLE: ${role}]  Email: ${email}  |  Password: ${password}`);
  doc.moveDown(0.3);

  instructions.forEach((inst, idx) => {
    doc.fillColor(textDark).fontSize(8.2).font('Helvetica').text(`${idx + 1}. `, { continued: true });
    doc.font('Helvetica-Bold').text(`${inst.bold} `, { continued: true });
    doc.font('Helvetica').text(inst.text, { lineGap: 1.5 });
  });

  doc.moveDown(0.5);
}

// Draw content
drawHeaderBanner();

// Section 1
sectionTitle('1. Executive Summary & The 4 Core Evidence Streams');
paragraph('ReviewForge replaces fragmented, biased annual appraisals with evidence-grounded performance evaluations. Google Gemini synthesizes every evaluation from 4 empirical organizational streams:');

bullet('1. Quantitative OKRs', 'Quarterly objective metrics, key result targets, and verified completion rates.');
bullet('2. 360° Peer Feedback', 'Multi-rater qualitative feedback and 1-5 scoring across 4 core competencies.');
bullet('3. Employee Self-Reflection', 'Self-documented achievements, roadblocks overcome, and personal growth targets.');
bullet('4. Continuous Manager Notes', 'Confidential coaching observations and milestone logs recorded throughout the year.');

// Section 2
sectionTitle('2. Seeded Test Accounts & Credentials');
paragraph('Pre-configured accounts for immediate sign-in at https://reviewforge-five.vercel.app/login (or click quick-fill buttons):');

const accounts = [
  ['Role', 'Name & Title', 'Corporate Email', 'Password'],
  ['Employee', 'Rahul Deshmukh (Staff Architect)', 'rahul.deshmukh@reviewforge.io', 'ReviewForgeDemo123!'],
  ['Peer Reviewer', 'Marcus Vance (Senior QA Architect)', 'marcus.vance@reviewforge.io', 'ReviewForgeDemo123!'],
  ['Manager', 'Elena Rostova (Engineering Lead)', 'elena.rostova@reviewforge.io', 'ReviewForgeDemo123!'],
  ['HR Admin', 'System Administrator', 'admin@gmail.com', 'Admin@123'],
];

const colX = [45, 125, 305, 455];
const colW = [80, 180, 150, 95];

let rowY = doc.y;
accounts.forEach((row, rIdx) => {
  const isHeader = rIdx === 0;
  const h = isHeader ? 16 : 15;

  if (isHeader) {
    doc.rect(45, rowY, 505, h).fill('#EDF2F7');
    doc.fillColor(primary).font('Helvetica-Bold').fontSize(8);
  } else {
    if (rIdx % 2 === 0) doc.rect(45, rowY, 505, h).fill('#F7FAFC');
    doc.fillColor(textDark).font('Helvetica').fontSize(7.8);
  }

  row.forEach((cell, cIdx) => {
    doc.text(cell, colX[cIdx] + 4, rowY + 3.5, { width: colW[cIdx] - 8, height: h });
  });

  doc.strokeColor(borderCol).lineWidth(0.5).rect(45, rowY, 505, h).stroke();
  rowY += h;
});
doc.y = rowY + 10;

// Section 3
sectionTitle('3. Complete Chronological Walkthrough (Step-by-Step)');
paragraph('Follow this exact 5-step operational journey from initial goal setting to final executive evaluation release:');

stepBox(
  'Step 1',
  'Employee Journey (Goals & Self-Reflection)',
  'Employee',
  'rahul.deshmukh@reviewforge.io',
  'ReviewForgeDemo123!',
  [
    { bold: 'Manage OKRs (/okrs):', text: 'View assigned goals (Autonomous Stratospheric Drone Fleet). Click "Update Progress" to record key results. Click "+ Add Objective" to create new goals. (Employees only see their own OKRs).' },
    { bold: 'Submit Self-Reflection (/self-reflections):', text: 'Click "+ New Reflection". Input major achievements, obstacles overcome, and next quarter growth targets. Click "Save Self-Reflection".' },
    { bold: 'Sign Out:', text: 'Click "Sign Out" at the bottom of the sidebar or top-right profile.' },
  ]
);

stepBox(
  'Step 2',
  'Peer Reviewer Journey (360° Feedback)',
  'Peer Reviewer',
  'marcus.vance@reviewforge.io',
  'ReviewForgeDemo123!',
  [
    { bold: 'Open Feedback Queue (/feedback):', text: 'Locate pending peer review request for Rahul Deshmukh.' },
    { bold: 'Submit 360° Evaluation:', text: 'Click "Provide Feedback". Score competencies (Architecture, Collaboration, Mentorship, Innovation) from 1-5. Write constructive qualitative feedback. Click "Submit Feedback".' },
    { bold: 'Sign Out:', text: 'Click "Sign Out" to end the peer session.' },
  ]
);

stepBox(
  'Step 3',
  'Manager Journey (Notes, AI Studio & Submission)',
  'Manager',
  'elena.rostova@reviewforge.io',
  'ReviewForgeDemo123!',
  [
    { bold: 'Add Confidential Manager Note (/manager-notes):', text: 'Click "+ New Note", select Rahul Deshmukh, record coaching notes, and save. (Manager notes are strictly private to leadership).' },
    { bold: 'Synthesize Review in AI Review Studio (/ai-review-studio):', text: 'Select Rahul Deshmukh. Observe all 4 evidence blocks marked Ready (OKRs, Peer Feedback, Self Reflection, Manager Notes). Click "Synthesize Review with AI" to let Google Gemini generate the appraisal.' },
    { bold: 'Review & Submit:', text: 'Review or edit the generated sections and rating scores, then click "Submit for Approval" to route into the executive calibration queue.' },
    { bold: 'Sign Out:', text: 'Click "Sign Out".' },
  ]
);

stepBox(
  'Step 4',
  'HR Administrator Journey (Approval, Release & Onboarding)',
  'HR Admin',
  'admin@gmail.com',
  'Admin@123',
  [
    { bold: 'Approve in Calibration Queue (/approvals):', text: 'View Rahul Deshmukh under "Awaiting Sign-off" and click "Approve Review".' },
    { bold: 'Release to Employee Portal:', text: 'Under "Approved & Calibrated Reviews", find Rahul\'s review and click "Release to Employee". Status changes to Released.' },
    { bold: 'Add Employees & Assign Managers (/employees):', text: 'Click "+ Add Employee". Fill Name, Email, Title, Department, and assign their reporting Manager. The system auto-generates a unique employee ID.' },
    { bold: 'Department & Cycle Governance:', text: 'Configure business units at /departments and launch review cycle timelines at /review-cycles.' },
    { bold: 'Sign Out:', text: 'Click "Sign Out".' },
  ]
);

stepBox(
  'Step 5',
  'Employee Verification (Viewing Released Review)',
  'Employee',
  'rahul.deshmukh@reviewforge.io',
  'ReviewForgeDemo123!',
  [
    { bold: 'Open Performance Reviews (/reviews):', text: 'Rahul now sees his finalized review with status Approved / Released, overall rating (4.8 / 5.0), and 94% Evidence Coverage.' },
    { bold: 'Inspect & Print Evaluation (/reviews/[id]):', text: 'Click "View / Print" to read the complete executive evaluation, OKR citations, and manager recommendations. Click "Export / Print PDF" for official records.' },
  ]
);

// Section 4
sectionTitle('4. Role-Based Access Control (RBAC) Matrix');

const matrix = [
  ['Capability', 'Employee', 'Peer', 'Manager', 'HR Admin'],
  ['Track Own OKRs', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['View Other Employees\' OKRs', 'No', 'No', 'Reports Only', 'All'],
  ['Submit Self-Reflection', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['Submit 360° Peer Feedback', 'Yes', 'Yes', 'Yes', 'Yes'],
  ['Write Private Manager Notes', 'No', 'No', 'Yes', 'Yes'],
  ['Generate AI Synthesis (Studio)', 'No', 'No', 'Yes', 'Yes'],
  ['Approve & Calibrate Reviews', 'No', 'No', 'Yes', 'Yes'],
  ['Release Review to Employee', 'No', 'No', 'Yes', 'Yes'],
  ['Add Employees & Managers', 'No', 'No', 'No', 'Yes'],
  ['Configure Review Cycles', 'No', 'No', 'No', 'Yes'],
];

const mX = [45, 235, 305, 375, 455];
const mW = [190, 70, 70, 80, 95];

let mY = doc.y;
matrix.forEach((row, rIdx) => {
  const isH = rIdx === 0;
  const h = isH ? 15 : 13.5;

  if (isH) {
    doc.rect(45, mY, 505, h).fill('#EDF2F7');
    doc.fillColor(primary).font('Helvetica-Bold').fontSize(7.5);
  } else {
    if (rIdx % 2 === 0) doc.rect(45, mY, 505, h).fill('#F7FAFC');
    doc.fillColor(textDark).font('Helvetica').fontSize(7.2);
  }

  row.forEach((cell, cIdx) => {
    doc.text(cell, mX[cIdx] + 3, mY + 2.5, { width: mW[cIdx] - 6, height: h });
  });

  doc.strokeColor(borderCol).lineWidth(0.5).rect(45, mY, 505, h).stroke();
  mY += h;
});
doc.y = mY + 10;

// Section 5
sectionTitle('5. Architectural Safeguards');
bullet('Mandatory Human-in-the-Loop', 'AI drafts are never published automatically; manager sign-off and explicit release are required.');
bullet('Empirical Evidence Grounding', 'The Google Gemini engine is strictly constrained to empirical citations from OKRs, feedback, reflections, and notes.');
bullet('Strict Data Segregation', 'RBAC prevents drafts, peer comments, or calibration scores from leaking before formal release.');

// Footer on all pages
const totalPages = doc.bufferedPageRange().count;
for (let i = 0; i < totalPages; i++) {
  doc.switchToPage(i);
  doc.strokeColor(borderCol).lineWidth(0.5).moveTo(45, 800).lineTo(550, 800).stroke();
  doc.fillColor(textMuted).fontSize(7.5).font('Helvetica').text('ReviewForge Enterprise Performance Intelligence  •  Confidential & Proprietary', 45, 806);
  doc.text(`Page ${i + 1} of ${totalPages}`, 480, 806, { align: 'right', width: 70 });
}

doc.end();

writeStream.on('finish', () => {
  console.log('PDF generated successfully at:', outputPath);
  try {
    fs.copyFileSync(outputPath, brainPath);
    console.log('Copied to brain artifact directory at:', brainPath);
  } catch (err) {
    console.error('Copy warning:', err.message);
  }
});
