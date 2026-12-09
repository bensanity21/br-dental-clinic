<?php
require_once __DIR__ . '/includes/page_auth.php';
requirePortalPageRole(['super-admin', 'secretary']);
require __DIR__ . '/admin.html';
