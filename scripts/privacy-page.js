// scripts/privacy-page.js - Privacy policy page chrome + clinic info.
import './layout.js?v=1';
import { initSiteNav, initBookingLinks, stampYear, loadClinicInfo } from './site.js?v=8';

initSiteNav();
initBookingLinks();
stampYear();
loadClinicInfo();
