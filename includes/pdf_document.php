<?php
// includes/pdf_document.php - small dependency-free PDF builder (A4, Helvetica).
//
// Used by the report PDF and the payment receipt PDF. Supports text with real
// Helvetica widths (for alignment, wrapping and truncation), filled boxes,
// lines, one embedded JPEG (the clinic logo) and the PDF standard security
// handler (RC4 128-bit, revision 3): anyone can open and print the file, but
// changing, annotating, filling or copying is not permitted. Like any PDF
// permission, readers honour it; it is not a guarantee against every tool.

final class PdfDocument
{
    public const W = 595.28;   // A4 width in points
    public const H = 841.89;   // A4 height in points

    /** Helvetica / Helvetica-Bold advance widths for ASCII 32..126 (per 1000 em). */
    private const WIDTHS = [
        'F1' => [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584],
        'F2' => [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584],
    ];

    /** @var string[] page content streams */
    private array $pages = [];
    private string $current = '';
    private ?array $image = null;
    private array $info = [];
    private ?string $ownerPassword = null;

    public function __construct(array $info = [])
    {
        $this->info = $info;
    }

    /** Restrict the file: open and print freely, no editing or copying. */
    public function restrict(string $ownerPassword): void
    {
        $this->ownerPassword = $ownerPassword;
    }

    /** Use a JPEG file (the logo). Returns false when it is not a usable JPEG. */
    public function useJpeg(string $path): bool
    {
        if (!is_file($path)) return false;
        $data = (string)file_get_contents($path);
        $info = @getimagesizefromstring($data);
        if (!$info || ($info[2] ?? 0) !== IMAGETYPE_JPEG) return false;
        $channels = (int)($info['channels'] ?? 3);
        $this->image = ['data' => $data, 'w' => (int)$info[0], 'h' => (int)$info[1],
            'cs' => $channels === 4 ? '/DeviceCMYK' : ($channels === 1 ? '/DeviceGray' : '/DeviceRGB')];
        return true;
    }

    private bool $pageOpen = false;

    public function addPage(): void
    {
        if ($this->pageOpen) $this->pages[] = $this->current;
        $this->current = '';
        $this->pageOpen = true;
    }

    public function pageCount(): int { return count($this->pages) + ($this->pageOpen ? 1 : 0); }

    /** Draw on every page once all pages exist (e.g. "Page 2 of 5"): fn($pdf, $page, $total). */
    public function eachPage(callable $draw): void
    {
        if ($this->pageOpen) { $this->pages[] = $this->current; $this->pageOpen = false; }
        $total = count($this->pages);
        foreach ($this->pages as $index => $content) {
            $this->current = $content;
            $draw($this, $index + 1, $total);
            $this->pages[$index] = $this->current;
        }
        $this->current = '';
    }

    /** Text to WinAnsi bytes (Helvetica's encoding); unsupported characters are transliterated. */
    public static function encode(string $text): string
    {
        $text = str_replace(['₱', '–', '—', '’', '‘', '“', '”', '…', '•', "\t"], ['PHP ', '-', '-', "'", "'", '"', '"', '...', '-', ' '], $text);
        $converted = @iconv('UTF-8', 'Windows-1252//TRANSLIT//IGNORE', $text);
        return $converted === false ? (string)preg_replace('/[^\x20-\x7E]/', '?', $text) : $converted;
    }

    /** Width of text in points. */
    public static function width(string $text, float $size, bool $bold = false): float
    {
        $table = self::WIDTHS[$bold ? 'F2' : 'F1'];
        $bytes = self::encode($text);
        $sum = 0;
        for ($i = 0, $n = strlen($bytes); $i < $n; $i++) {
            $code = ord($bytes[$i]);
            $sum += ($code >= 32 && $code <= 126) ? $table[$code - 32] : 556;
        }
        return $sum * $size / 1000;
    }

    /** Shorten text with "..." so it fits the width. */
    public static function fit(string $text, float $max, float $size, bool $bold = false): string
    {
        if (self::width($text, $size, $bold) <= $max) return $text;
        while ($text !== '' && self::width($text . '...', $size, $bold) > $max) $text = mb_substr($text, 0, -1);
        return rtrim($text) . '...';
    }

    /** Break text into lines no wider than $max. @return string[] */
    public static function wrap(string $text, float $max, float $size, bool $bold = false): array
    {
        $lines = [];
        foreach (preg_split('/\R/u', $text) ?: [''] as $paragraph) {
            $line = '';
            foreach (preg_split('/\s+/u', trim($paragraph)) ?: [] as $word) {
                $try = $line === '' ? $word : $line . ' ' . $word;
                if (self::width($try, $size, $bold) <= $max) { $line = $try; continue; }
                if ($line !== '') $lines[] = $line;
                $line = self::width($word, $size, $bold) <= $max ? $word : self::fit($word, $max, $size, $bold);
            }
            $lines[] = $line;
        }
        return $lines ?: [''];
    }

    private static function color(array $rgb): string
    {
        return sprintf('%.3F %.3F %.3F', $rgb[0] / 255, $rgb[1] / 255, $rgb[2] / 255);
    }

    private static function str(string $bytes): string
    {
        return '(' . str_replace(['\\', '(', ')', "\r", "\n"], ['\\\\', '\\(', '\\)', ' ', ' '], $bytes) . ')';
    }

    /**
     * Draw text. $y is the baseline measured from the TOP of the page.
     * $align: left (x = left edge), right (x = right edge), center (x = middle).
     */
    public function text(float $x, float $y, string $text, float $size = 10, bool $bold = false, array $rgb = [31, 42, 48], string $align = 'left'): void
    {
        if ($align === 'right') $x -= self::width($text, $size, $bold);
        elseif ($align === 'center') $x -= self::width($text, $size, $bold) / 2;
        $this->current .= sprintf("BT /%s %.2F Tf %s rg %.2F %.2F Td %s Tj ET\n",
            $bold ? 'F2' : 'F1', $size, self::color($rgb), $x, self::H - $y, self::str(self::encode($text)));
    }

    /** Filled rectangle; $y is the TOP edge measured from the top of the page. */
    public function rect(float $x, float $y, float $w, float $h, array $fill, ?array $stroke = null, float $radius = 0): void
    {
        $by = self::H - $y - $h;
        $path = $radius > 0 ? $this->roundedPath($x, $by, $w, $h, min($radius, $w / 2, $h / 2)) : sprintf("%.2F %.2F %.2F %.2F re\n", $x, $by, $w, $h);
        $op = $stroke ? 'B' : 'f';
        $this->current .= 'q ' . self::color($fill) . ' rg ' . ($stroke ? self::color($stroke) . ' RG 0.75 w ' : '') . "\n" . $path . $op . " Q\n";
    }

    private function roundedPath(float $x, float $y, float $w, float $h, float $r): string
    {
        $k = 0.5523 * $r;
        return sprintf("%.2F %.2F m %.2F %.2F l %.2F %.2F %.2F %.2F %.2F %.2F c %.2F %.2F l %.2F %.2F %.2F %.2F %.2F %.2F c %.2F %.2F l %.2F %.2F %.2F %.2F %.2F %.2F c %.2F %.2F l %.2F %.2F %.2F %.2F %.2F %.2F c h\n",
            $x + $r, $y, $x + $w - $r, $y, $x + $w - $r + $k, $y, $x + $w, $y + $r - $k, $x + $w, $y + $r,
            $x + $w, $y + $h - $r, $x + $w, $y + $h - $r + $k, $x + $w - $r + $k, $y + $h, $x + $w - $r, $y + $h,
            $x + $r, $y + $h, $x + $r - $k, $y + $h, $x, $y + $h - $r + $k, $x, $y + $h - $r,
            $x, $y + $r, $x, $y + $r - $k, $x + $r - $k, $y, $x + $r, $y);
    }

    /** Line from (x1,y1) to (x2,y2), y measured from the top. */
    public function line(float $x1, float $y1, float $x2, float $y2, array $rgb = [215, 226, 222], float $width = 0.75): void
    {
        $this->current .= sprintf("q %s RG %.2F w %.2F %.2F m %.2F %.2F l S Q\n", self::color($rgb), $width, $x1, self::H - $y1, $x2, self::H - $y2);
    }

    /** Draw the JPEG set with useJpeg(); $y is the top edge. */
    public function drawImage(float $x, float $y, float $w, float $h): void
    {
        if (!$this->image) return;
        $this->current .= sprintf("q %.2F 0 0 %.2F %.2F %.2F cm /Im1 Do Q\n", $w, $h, $x, self::H - $y - $h);
    }

    // ------------------------------------------------------------ output

    private static function rc4(string $key, string $data): string
    {
        $s = range(0, 255);
        $j = 0;
        $keyLength = strlen($key);
        for ($i = 0; $i < 256; $i++) {
            $j = ($j + $s[$i] + ord($key[$i % $keyLength])) & 255;
            [$s[$i], $s[$j]] = [$s[$j], $s[$i]];
        }
        $i = $j = 0;
        $out = '';
        for ($n = 0, $len = strlen($data); $n < $len; $n++) {
            $i = ($i + 1) & 255;
            $j = ($j + $s[$i]) & 255;
            [$s[$i], $s[$j]] = [$s[$j], $s[$i]];
            $out .= $data[$n] ^ chr($s[($s[$i] + $s[$j]) & 255]);
        }
        return $out;
    }

    private const PAD = "\x28\xBF\x4E\x5E\x4E\x75\x8A\x41\x64\x00\x4E\x56\xFF\xFA\x01\x08\x2E\x2E\x00\xB6\xD0\x68\x3E\x80\x2F\x0C\xA9\xFE\x64\x53\x69\x7A";

    /** Standard security handler, revision 3, 128-bit key. Returns [O, U, P, key]. */
    private function securityValues(string $fileId): array
    {
        $pad = static fn(string $password): string => substr($password . self::PAD, 0, 32);
        // Permissions: print (bit 3), accessibility extraction (bit 10), high-quality print (bit 12).
        $permissions = (int)(0xFFFFF0C0 | 4 | 512 | 2048);
        if ($permissions > 0x7FFFFFFF) $permissions -= 0x100000000;
        // O entry (algorithm 3)
        $ownerKey = md5($pad((string)$this->ownerPassword), true);
        for ($i = 0; $i < 50; $i++) $ownerKey = md5($ownerKey, true);
        $o = self::rc4($ownerKey, $pad(''));
        for ($i = 1; $i <= 19; $i++) {
            $o = self::rc4(implode('', array_map(static fn($c) => chr(ord($c) ^ $i), str_split($ownerKey))), $o);
        }
        // File key (algorithm 2) with an empty user password
        $key = md5($pad('') . $o . pack('V', $permissions) . $fileId, true);
        for ($i = 0; $i < 50; $i++) $key = md5($key, true);
        // U entry (algorithm 5)
        $u = self::rc4($key, md5(self::PAD . $fileId, true));
        for ($i = 1; $i <= 19; $i++) {
            $u = self::rc4(implode('', array_map(static fn($c) => chr(ord($c) ^ $i), str_split($key))), $u);
        }
        return [$o, $u . str_repeat("\0", 16), $permissions, $key];
    }

    public function output(): string
    {
        if ($this->pageOpen) { $this->pages[] = $this->current; $this->current = ''; $this->pageOpen = false; }
        if (!$this->pages) $this->pages[] = '';
        $fileId = md5(uniqid('', true) . random_bytes(8), true);
        $security = $this->ownerPassword !== null ? $this->securityValues($fileId) : null;
        $encrypt = static function (int $objectId, string $data) use ($security): string {
            if (!$security) return $data;
            $objectKey = substr(md5($security[3] . substr(pack('V', $objectId), 0, 3) . "\0\0", true), 0, 16);
            return self::rc4($objectKey, $data);
        };
        $hexString = static fn(string $bytes): string => '<' . bin2hex($bytes) . '>';

        $objects = [];
        $objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        $objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
        $objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
        $next = 5;
        $imageRef = '';
        if ($this->image) {
            $id = $next++;
            $data = $encrypt($id, $this->image['data']);
            $objects[$id] = ['dict' => '<< /Type /XObject /Subtype /Image /Width ' . $this->image['w'] . ' /Height ' . $this->image['h']
                . ' /ColorSpace ' . $this->image['cs'] . ' /BitsPerComponent 8 /Filter /DCTDecode /Length ' . strlen($data) . ' >>', 'stream' => $data];
            $imageRef = ' /XObject << /Im1 ' . $id . ' 0 R >>';
        }
        $kids = [];
        foreach ($this->pages as $content) {
            $pageId = $next++;
            $streamId = $next++;
            $kids[] = $pageId . ' 0 R';
            $compressed = $encrypt($streamId, (string)gzcompress($content, 6));
            $objects[$pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' . self::W . ' ' . self::H . '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' . $imageRef . ' >> /Contents ' . $streamId . ' 0 R >>';
            $objects[$streamId] = ['dict' => '<< /Filter /FlateDecode /Length ' . strlen($compressed) . ' >>', 'stream' => $compressed];
        }
        $objects[2] = '<< /Type /Pages /Kids [' . implode(' ', $kids) . '] /Count ' . count($kids) . ' >>';
        $infoId = $next++;
        $infoParts = [];
        foreach (['Title', 'Author', 'Subject', 'Creator'] as $field) {
            if (!empty($this->info[$field])) $infoParts[] = '/' . $field . ' ' . $hexString($encrypt($infoId, self::encode((string)$this->info[$field])));
        }
        $infoParts[] = '/Producer ' . $hexString($encrypt($infoId, 'BR Dental Clinic'));
        $infoParts[] = '/CreationDate ' . $hexString($encrypt($infoId, 'D:' . date('YmdHis')));
        $objects[$infoId] = '<< ' . implode(' ', $infoParts) . ' >>';
        $encryptRef = '';
        if ($security) {
            $encId = $next++;
            $objects[$encId] = '<< /Filter /Standard /V 2 /R 3 /Length 128 /O ' . $hexString($security[0]) . ' /U ' . $hexString($security[1]) . ' /P ' . $security[2] . ' >>';
            $encryptRef = ' /Encrypt ' . $encId . ' 0 R';
        }
        ksort($objects);
        $pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
        $offsets = [];
        foreach ($objects as $id => $object) {
            $offsets[$id] = strlen($pdf);
            $body = is_array($object) ? $object['dict'] . "\nstream\n" . $object['stream'] . "\nendstream" : $object;
            $pdf .= $id . " 0 obj\n" . $body . "\nendobj\n";
        }
        $xref = strlen($pdf);
        $size = max(array_keys($objects)) + 1;
        $pdf .= "xref\n0 $size\n0000000000 65535 f \n";
        for ($id = 1; $id < $size; $id++) $pdf .= sprintf('%010d 00000 n ', $offsets[$id] ?? 0) . "\n";
        $idHex = bin2hex($fileId);
        $pdf .= "trailer\n<< /Size $size /Root 1 0 R /Info $infoId 0 R$encryptRef /ID [<$idHex> <$idHex>] >>\nstartxref\n$xref\n%%EOF";
        return $pdf;
    }
}

/** Password used to protect exported files: env or local secrets, else derived from the encryption key. Never sent to the browser. */
function exportProtectionPassword(): string
{
    $configured = getenv('REPORT_PROTECTION_PASSWORD');
    if ($configured === false || trim($configured) === '') {
        $secretsPath = dirname(__DIR__) . '/config/secrets.local.php';
        $secrets = is_file($secretsPath) ? (require $secretsPath) : [];
        $configured = is_array($secrets) ? (string)($secrets['report_protection_password'] ?? '') : '';
    }
    if (trim((string)$configured) !== '') return (string)$configured;
    return substr(hash_hmac('sha256', 'br-dental-export-protection', (string)ENCRYPTION_KEY), 0, 32);
}
