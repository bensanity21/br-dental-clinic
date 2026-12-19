// Canonical service artwork mapping shared by the public site and portals.
export function serviceImage(name) {
  const n = String(name || '').toLowerCase();
  // Order matters: partial/complete before generic "denture"; impacted molar before "extract".
  if (n.includes('partial') && n.includes('denture')) return 'assets/services/partial-dentures.jpg';
  if (n.includes('complete') && n.includes('denture')) return 'assets/services/complete-dentures-optimized.jpg';
  if (n.includes('denture')) return 'assets/services/complete-dentures-optimized.jpg';
  if (n.includes('impacted') || n.includes('molar')) return 'assets/services/removal-of-impacted-molar-optimized.jpg';
  if (n.includes('extract')) return 'assets/services/tooth-extraction.jpg';
  if (n.includes('clean') || n.includes('prophy')) return 'assets/services/dental-cleaning.jpg';
  if (n.includes('fill') || n.includes('composite')) return 'assets/services/composite-filling.jpg';
  if (n.includes('crown')) return 'assets/services/dental-crowns.jpg';
  if (n.includes('fluoride')) return 'assets/services/fluoride-application.jpg';
  if (n.includes('ortho') || n.includes('brace')) return 'assets/services/orthodontic-treatment.jpg';
  if (n.includes('whiten')) return 'assets/services/whitening.svg';
  if (n.includes('canal')) return 'assets/services/root-canal.svg';
  return 'assets/services/general-care.svg';
}
