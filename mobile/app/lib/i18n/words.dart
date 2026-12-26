/// Texts that reach the screen through a variable, so that nothing where they are written says they are texts: the
/// fixed vocabularies ARGUS ships (shown with word(); the web's i18n/words.ts), and names kept in constants or sent
/// by ARGUS (shown with tr()). Only the check of the translations reads this list (test/i18n_test.dart).
library;

import 'i18n.dart';

final words = [
  // A ticket's states on their buttons.
  msg('Closed'),
  // Replacing a unit, a photographed rack.
  msg('incoming'), msg('front'), msg('rear'), msg('rack photo'), msg('activity'),
  msg('new'), msg('open'), msg('in progress'), msg('waiting'), msg('on hold'), msg('closed'), msg('done'),
  msg('resolved'), msg('cancelled'), msg('to do'), msg('reopened'), msg('critical'), msg('highest'), msg('high'),
  msg('medium'), msg('low'), msg('lowest'), msg('draft'), msg('in review'), msg('approved'), msg('effective'),
  msg('superseded'), msg('obsolete'), msg('archived'), msg('active'), msg('retired'), msg('merged'), msg('planned'),
  msg('installed'), msg('in stock'), msg('in repair'), msg('decommissioned'), msg('scrapped'), msg('confirmed'),
  msg('proposed'), msg('rejected'), msg('withdrawn'), msg('accepted'), msg('outranked'), msg('pending'),
  msg('ignored'), msg('past'), msg('current'), msg('future'), msg('failure'), msg('maintenance'), msg('upgrade'),
  msg('relocation'), msg('decommissioning'), msg('unknown'), msg('position'), msg('route'), msg('outline'),
  msg('created'), msg('edit'), msg('update'), msg('location'), msg('attachment'), msg('label'), msg('mapped'),
  msg('type changed'), msg('type migrated'), msg('qrcode'), msg('barcode'), msg('serial'), msg('rfid'), msg('user'),
  msg('vendor'), msg('system'), msg('read'), msg('create'), msg('modify'), msg('delete'), msg('approve'),
  msg('manage members'), msg('applied'), msg('failed'), msg('published'), msg('running'), msg('completed'),
  msg('succeeded'), msg('skipped'), msg('finalized'), msg('ready to publish'), msg('awaiting approval'),
  msg('awaiting mapping'), msg('verified'), msg('rolled back'), msg('reverted'), msg('ready to finalize'),
  msg('dry run ready'), msg('unmatched'), msg('ambiguous'), msg('refused'), msg('ready'), msg('queued'), msg('sending'), msg('conflict'),
  msg('quarantined'), msg('publishing'), msg('passed'), msg('inferred'), msg('discarded'), msg('verifying'),
  msg('transferring'), msg('stale'), msg('staging'), msg('requested'), msg('previewed'), msg('needs decisions'),
  msg('importing'), msg('generating'), msg('finished'), msg('expired'), msg('evidence'), msg('declined'),
  msg('consistent'), msg('complete'), msg('candidate'), msg('blocked'), msg('applying'), msg('abandoned'),
  msg('revoked'), msg('analysing'), msg('full'), msg('selective'), msg('incremental'), msg('provisional'),
  msg('warning'), msg('error'), msg('info'), msg('saved'), msg('partial'), msg('deprecated'), msg('validated'),
  msg('suspended'), msg('review'), msg('asset'), msg('ticket'), msg('document'), msg('robot'), msg('personal'),
  msg('high risk'), msg('procedure'), msg('note'), msg('manual'), msg('drawing'), msg('runbook'),
  msg('specification'), msg('design report'), msg('test report'), msg('maintenance report'),
  msg('commissioning record'), msg('logbook entry'), msg('meeting minutes'), msg('safety document'),
  msg('work instruction'), msg('paste'), msg('email'), msg('intake'), msg('import'), msg('official'),
  msg('workspace'), msg('chosen by you'), msg('the official template'), msg('fetching'), msg('invalid'),
  msg('signed'), msg('unsigned'), msg('Radiation area'), msg('Laser controlled area'), msg('Access zone'),
  msg('Supervised radiation area'), msg('Controlled radiation area'), msg('Prohibited radiation area'),
  msg('Entry is interlocked'), msg('Entry is radiation-controlled'), msg('drawn'), msg('indoors'), msg('image'),
  msg('pdf'), msg('dxf'), msg('svg'), msg('rack photo'), msg('photo'), msg('typed'),
  msg('seen on the photo of the rack'), msg('read on the rails'), msg('the numbers on the rails'),
  msg('Jira objects'), msg('Jira tickets'), msg('EPIK8s control'), msg('Spreadsheet'), msg('Import complete'),
  msg('Transfer complete'), msg('tag'), msg('Assignee'), msg('Status'), msg('Priority'), msg('Attachment'),
  msg('Attachment audience'), msg('Linked asset'), msg('Linked ticket'), msg('Linked document'), msg('Asset'),
  msg('Team'), msg('Ticket created'), msg('priority'), msg('summary'), msg('impact'), msg('subject'), msg('labels'),
  msg('keywords'), msg('approver'), msg('assignee'), msg('resolution'), msg('comment'), msg('deleted'),
  msg('requester'), msg('internal'), msg('string'), msg('text'), msg('integer'), msg('float'), msg('boolean'),
  msg('date'), msg('datetime'), msg('enumeration'), msg('reference'), msg('current user'), msg('group'), msg('name'),
  msg('key'), msg('units'), msg('height u'), msg('start u'), msg('face'), msg('manufacturer'), msg('model'),
  msg('type'),
];

final constants = [
  // The sign-in buttons of a build that names none (core/config.dart).
  msg('Sign in with your organization account'), msg('Google or ARGUS account'),
  // How a list is sorted (data/browse_repository.dart).
  msg('Name'), msg('Created'), msg('Updated'),
  // The kinds of label (domain/capture.dart).
  msg('QR code'), msg('Serial number'), msg('Barcode'), msg('DataMatrix'), msg('Inventory number'), msg('Asset tag'),
  msg('RFID / NFC'), msg('Other name'),
  // The states a document list is narrowed to, and what raw text is.
  msg('Any'), msg('Draft'), msg('In review'), msg('Approved'), msg('Published'), msg('Review overdue'),
  msg('Notes or a transcript'), msg('An e-mail'), msg('A page or a file'), msg('A dictation or a photographed page'),
  // Going about in 3D, and the layers of a plan (they come with the drawing).
  msg('From above'), msg('One finger turns the view, two move and zoom it'), msg('Walk'),
  msg('A finger looks around, the stick goes'), msg('Fly'), msg('The same, up and down too'),
  msg('Rooms and accesses'), msg('Racks'), msg('Main fixed plant'), msg('Other devices'), msg('Cables and pipes'),
  msg('Open tickets'), msg('Activities'), msg('Beamline'), msg('Zones'),
  // The destinations (features/shell/app_shell.dart), what an attachment is for, every type.
  msg('Home'), msg('Explore'), msg('Work'), msg('Documents'), msg('Ask'),
  msg('{what} for the ticket'), msg('{what} for the equipment'), msg('{what} for the document'), msg('All types'),
];
