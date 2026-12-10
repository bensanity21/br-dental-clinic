<?php
/**
 * tests/bootstrap.php - shared helpers for the test suite.
 *
 * The suite runs the real API over HTTP against an isolated MySQL database
 * (clinic_test by default) started on its own PHP dev server, so a test run
 * never touches the live `clinic` database.
 *
 * No external dependencies: plain PHP + curl extension.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

const TEST_DB = 'clinic_test';
const TEST_PORT = 8099;
const TEST_BASE = 'http://127.0.0.1:8099';
const SESSION_COOKIE_NAME = 'br_dental_session';

// ---------------------------------------------------------------- environment

function testProjectRoot(): string
{
    return dirname(__DIR__);
}

/** Password hash for the seeded accounts used by the suite. */
function testHash(string $password): string
{
    return password_hash($password, PASSWORD_BCRYPT, ['cost' => 4]); // low cost: tests only
}

/**
 * Rebuild the isolated test database from clinic.sql.
 * Destructive only to TEST_DB - never to the live database.
 */
function testResetDatabase(): void
{
    $root = testProjectRoot();
    $sql  = file_get_contents($root . '/clinic.sql');
    if ($sql === false) {
        throw new RuntimeException('cannot read clinic.sql');
    }

    // Retarget every schema reference at the test database.
    $sql = str_replace('`clinic`', '`' . TEST_DB . '`', $sql);
    $sql = preg_replace('/^USE `clinic`;/m', 'USE `' . TEST_DB . '`;', $sql);

    $tmp = sys_get_temp_dir() . '/br_test_schema.sql';
    file_put_contents($tmp, $sql);

    testMysql('DROP DATABASE IF EXISTS `' . TEST_DB . '`;');
    testMysql('CREATE DATABASE `' . TEST_DB . '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');
    testMysqlFile($tmp);
    @unlink($tmp);

    // Fast hashes so login tests are quick.
    testMysql(sprintf(
        "USE `%s`; UPDATE users SET password_hash = %s;",
        TEST_DB,
        testPdoFor(TEST_DB)->quote(testHash('TestPass123!'))
    ));

    testSeedTestPatients();
    testSeedSecretary();
    testSeedAdminMfa();
}

/** A staff fixture starts unenrolled so login tests exercise Secretary MFA setup. */
function testSeedSecretary(): void
{
    $pdo = testPdoFor(TEST_DB);
    $stmt = $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role, email_verified_at)
        VALUES ('Test Secretary', 'secretary@test.com', ?, 'secretary', NOW())");
    $stmt->execute([testHash('TestPass123!')]);
}

/**
 * Give the super-admin a known TOTP secret so the suite can complete MFA
 * without a human authenticator. Only touches TEST_DB.
 */
function testSeedAdminMfa(): void
{
    require_once dirname(__DIR__) . '/includes/encrypt.php';
    $pdo = testPdoFor(TEST_DB);
    $secret = TestClient::TEST_ADMIN_TOTP_SECRET;
    $pdo->prepare(
        "UPDATE users SET mfa_enabled_at = NOW(), mfa_totp_secret = ?, mfa_last_used_step = NULL
         WHERE role = 'super-admin'"
    )->execute([encryptData($secret)]);
}

/**
 * clinic.sql ships only the three staff accounts, so the suite adds its own
 * patients. Extra accounts are created here rather than in the seed file so the
 * shipped database stays exactly as it was.
 */
function testSeedTestPatients(): void
{
    $pdo = testPdoFor(TEST_DB);
    $accounts = [
        ['Test Patient Jane', 'jane@test.com'],
        ['Test Patient Ben',  'cagurol2benedict1@gmail.com'],
    ];
    $insert = $pdo->prepare(
        "INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'patient')"
    );
    foreach ($accounts as [$name, $email]) {
        $exists = $pdo->prepare("SELECT id FROM users WHERE email = ?");
        $exists->execute([$email]);
        if (!$exists->fetch()) {
            $insert->execute([$name, $email, testHash('TestPass123!')]);
        }
    }
}

/** Login, account/IP, signup, and reset limits are isolated between tests. */
function testClearRateLimits(): void
{
    testMysql("USE `" . TEST_DB . "`; DELETE FROM login_attempts; DELETE FROM login_rate_limits;");
}

/** Run a statement as MySQL root through the CLI (avoids PDO buffering quirks). */
function testMysql(string $sql): void
{
    $cmd = sprintf('"%s" -u root -e %s 2>&1', testMysqlBin(), testShellArg($sql));
    exec($cmd, $out, $code);
    if ($code !== 0) {
        throw new RuntimeException('mysql failed: ' . implode("\n", $out));
    }
}

function testMysqlFile(string $path): void
{
    $cmd = sprintf('"%s" -u root < %s 2>&1', testMysqlBin(), testShellArg($path));
    exec($cmd, $out, $code);
    if ($code !== 0) {
        throw new RuntimeException('mysql import failed: ' . implode("\n", $out));
    }
}

/** Quote a single command argument for exec() on the current shell. */
function testShellArg(string $value): string
{
    if (PHP_OS_FAMILY === 'Windows') {
        return '"' . str_replace('"', '\\"', $value) . '"';
    }
    return escapeshellarg($value);
}

function testMysqlBin(): string
{
    $candidates = [
        'C:/xampp/mysql/bin/mysql.exe',
        '/c/xampp/mysql/bin/mysql.exe',
        'mysql',
    ];
    foreach ($candidates as $c) {
        if ($c === 'mysql' || file_exists($c)) return $c;
    }
    return 'mysql';
}

function testPdoFor(string $database): PDO
{
    return new PDO(
        'mysql:host=127.0.0.1;dbname=' . $database . ';charset=utf8mb4',
        'root',
        '',
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]
    );
}

// ------------------------------------------------------------------- server

/**
 * Make sure a test server is answering on TEST_PORT.
 *
 * Reuses one that is already running (so the suite can be re-run without
 * restarting), otherwise launches a detached PHP dev server pointed at the
 * isolated test database. The server is left running at the end of the suite;
 * tests/stop-server.php shuts it down.
 */
function testServerEnsure(): void
{
    if (testServerUp()) return;

    // A port can be LISTENING while the process behind it is dead or wedged, in
    // which case every request hangs. Kill anything stale before starting.
    testStopServer();
    usleep(400000);

    $root = testProjectRoot();

    // Launch PHP directly, not through cmd. Wrapping in 'cmd /C start' waits for
    // the child on Windows when there is no console, which hangs the suite.
    $descriptors = [
        0 => ['file', 'NUL', 'r'],
        1 => ['file', sys_get_temp_dir() . '/br_test_server.out', 'a'],
        2 => ['file', sys_get_temp_dir() . '/br_test_server.err', 'a'],
    ];

    $env = [
        'DB_NAME'  => TEST_DB,
        'APP_ENV'  => 'testing',
        'APP_BASE_URL' => TEST_BASE,
        // Keep API integration tests from using a developer's SMTP secrets.
        // The loopback port is intentionally closed, so delivery fails fast.
        'SMTP_HOST' => '127.0.0.1',
        'SMTP_PORT' => '1',
        'SMTP_SECURE' => 'none',
        'SMTP_USER' => 'test@local.invalid',
        'SMTP_PASS' => 'test-only',
        'SMTP_FROM' => 'clinic@local.invalid',
        'PATH'     => getenv('PATH'),
        'SystemRoot' => getenv('SystemRoot'),
    ];

    $proc = @proc_open(
        ['C:\xampp\php\php.exe', '-S', '127.0.0.1:' . TEST_PORT, '-t', $root],
        $descriptors,
        $pipes,
        $root,
        $env
    );

    if (!is_resource($proc)) {
        throw new RuntimeException('Could not launch the test server process.');
    }

    // Release the process handle immediately. Keeping it open makes PHP wait for
    // the child at shutdown, which hangs the suite because the server never exits.
    // The server itself keeps running; tests/stop-server.php shuts it down by port.
    unset($proc);

    for ($i = 0; $i < 80; $i++) {
        usleep(250000);
        if (testServerUp()) return;
    }

    $err = @file_get_contents(sys_get_temp_dir() . '/br_test_server.err') ?: '';

    throw new RuntimeException(
        'Test server is not answering on port ' . TEST_PORT . ".\n" .
        ($err !== '' ? "Server output:\n" . $err . "\n" : '') .
        'Start it manually in another terminal:' . "\n" .
        '  cd "' . $root . '"' . "\n" .
        '  DB_NAME=' . TEST_DB . ' APP_ENV=testing APP_BASE_URL=' . TEST_BASE . ' php -S 127.0.0.1:' . TEST_PORT . ' -t .'
    );
}

/**
 * Check the server is not merely listening but actually answering HTTP.
 * A TCP connect alone is not enough: a half-dead process still accepts
 * connections, so every subsequent request would hang.
 */
function testServerUp(): bool
{
    $ch = @curl_init('http://127.0.0.1:' . TEST_PORT . '/api/settings/public.php');
    if ($ch === false) {
        // No curl in this build: fall back to a plain socket check.
        $fp = @fsockopen('127.0.0.1', TEST_PORT, $errno, $errstr, 0.4);
        if (!$fp) return false;
        fclose($fp);
        return true;
    }

    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT        => 5,
        CURLOPT_CONNECTTIMEOUT => 2,
    ]);
    curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    return $code > 0;
}

function testStopServer(): void
{
    // Windows: find the PID listening on TEST_PORT and kill it.
    exec('netstat -ano | findstr :' . TEST_PORT, $out);
    foreach ($out as $line) {
        if (preg_match('/LISTENING\s+(\d+)/', $line, $m)) {
            exec('taskkill /F /PID ' . $m[1] . ' 2>&1');
        }
    }
}

// ------------------------------------------------------------------- client

/** In-memory cookie jar per simulated user. */
final class TestClient
{
    private ?string $sessionCookie = null;
    public ?string $csrf = null;
    public ?array $user = null;
    private ?string $totpSecret = null;

    public function __construct(public string $label = 'anon')
    {
    }

    /**
     * Perform a request. Returns [status, decodedBody, rawBody].
     */
    public function request(string $method, string $path, ?array $body = null, bool $withCsrf = true): array
    {
        $ch = curl_init(TEST_BASE . '/' . ltrim($path, '/'));
        $headers = ['Accept: application/json'];
        if ($this->sessionCookie !== null) {
            $headers[] = 'Cookie: ' . SESSION_COOKIE_NAME . '=' . $this->sessionCookie;
        }
        $responseCookie = null;

        if ($body !== null) {
            $payload = json_encode($body);
            curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
            $headers[] = 'Content-Type: application/json';
        }
        if ($withCsrf && $this->csrf !== null && strtoupper($method) !== 'GET') {
            $headers[] = 'X-CSRF-Token: ' . $this->csrf;
        }

        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST  => strtoupper($method),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_HEADERFUNCTION => static function ($curl, string $line) use (&$responseCookie): int {
                if (stripos($line, 'Set-Cookie: ' . SESSION_COOKIE_NAME . '=') === 0
                    && preg_match('/^Set-Cookie:\s*' . preg_quote(SESSION_COOKIE_NAME, '/') . '=([^;]*)/i', $line, $m)) {
                    $responseCookie = trim($m[1]);
                }
                return strlen($line);
            },
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_TIMEOUT        => 20,
        ]);

        $raw    = (string)curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($responseCookie !== null) {
            $this->sessionCookie = $responseCookie === '' ? null : $responseCookie;
        }

        $decoded = json_decode($raw, true);
        return [$status, is_array($decoded) ? $decoded : null, $raw];
    }

    /** Read this client's current session cookie value. */
    public function sessionId(): ?string
    {
        return $this->sessionCookie;
    }

    public function get(string $path): array   { return $this->request('GET', $path); }
    public function post(string $path, array $body = []): array { return $this->request('POST', $path, $body); }
    public function patch(string $path, array $body = []): array { return $this->request('PATCH', $path, $body); }
    public function delete(string $path, array $body = []): array { return $this->request('DELETE', $path, $body); }

    /** Log in and remember the CSRF token. Returns the decoded response. */
    public function login(string $email, string $password): array
    {
        [$status, $res] = $this->post('api/login.php', ['email' => $email, 'password' => $password]);
        if (($res['success'] ?? false) !== true) {
            return [$status, $res];
        }

        $data = $res['data'] ?? [];

        // Staff sign-in always goes through MFA (enroll or challenge).
        // Complete it here so the suite gets a fully authenticated session.
        if (!empty($data['mfa_enrollment_required'])) {
            $this->csrf = $data['csrf_token'] ?? $this->csrf;
            return $this->completeMfaEnrollment();
        }
        if (!empty($data['mfa_required'])) {
            $this->csrf = $data['csrf_token'] ?? $this->csrf;
            return $this->completeMfaChallenge();
        }

        $this->csrf = $data['csrf_token'] ?? null;
        $this->user = $data;
        return [$status, $res];
    }

    /** First-time staff MFA setup: fetch the setup key, prove a TOTP code. */
    private function completeMfaEnrollment(): array
    {
        [$s1, $setup] = $this->post('api/auth/mfa.php', ['action' => 'begin-enrollment']);
        if (($setup['success'] ?? false) !== true || empty($setup['data']['secret'])) {
            return [$s1, $setup];
        }
        $secret = (string)$setup['data']['secret'];
        $this->totpSecret = $secret;
        $code = self::totpCode($secret);
        return $this->post('api/auth/mfa.php', ['action' => 'verify', 'code' => $code]);
    }

    /** Subsequent staff MFA challenge using a previously enrolled secret. */
    private function completeMfaChallenge(): array
    {
        if ($this->totpSecret === null) {
            $this->totpSecret = self::TEST_ADMIN_TOTP_SECRET;
        }
        // TOTP steps are monotonic; clear the high-water mark so two logins
        // inside the same 30-second window both succeed in the suite.
        testPdoFor(TEST_DB)->exec(
            "UPDATE users SET mfa_last_used_step = NULL WHERE role IN ('super-admin', 'secretary')"
        );
        $code = self::totpCode($this->totpSecret);
        [$status, $res] = $this->post('api/auth/mfa.php', ['action' => 'verify', 'code' => $code]);
        if (($res['success'] ?? false) === true) {
            $this->csrf = $res['data']['csrf_token'] ?? $this->csrf;
            $this->user = $res['data'] ?? null;
        }
        return [$status, $res];
    }

    /** Six-digit TOTP for the given base32 secret at the current time step. */
    public static function totpCode(string $secret): string
    {
        require_once dirname(__DIR__) . '/includes/totp.php';
        $code = totpCodeAt($secret, time());
        if ($code === null) {
            throw new RuntimeException('failed to compute TOTP for test login');
        }
        return $code;
    }

    /** Shared secret used when the suite seeds super-admin MFA in the test DB. */
    public const TEST_ADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
}

// ------------------------------------------------------------------- runner

final class TestRunner
{
    public array $results = [];
    private int $passed = 0;
    private int $failed = 0;
    private string $suite = '';

    public function suite(string $name): void
    {
        $this->suite = $name;
        echo "\n\033[1m" . $name . "\033[0m\n";
    }

    public function ok(bool $condition, string $description, string $detail = ''): bool
    {
        if ($condition) {
            $this->passed++;
            echo "  \033[32mPASS\033[0m " . $description . "\n";
        } else {
            $this->failed++;
            echo "  \033[31mFAIL\033[0m " . $description . ($detail !== '' ? "  \033[33m[" . $detail . "]\033[0m" : '') . "\n";
        }
        $this->results[] = [$condition, $this->suite, $description, $detail];
        return $condition;
    }

    public function eq(mixed $expected, mixed $actual, string $description): bool
    {
        return $this->ok(
            $expected === $actual,
            $description,
            'expected ' . var_export($expected, true) . ', got ' . var_export($actual, true)
        );
    }

    public function summary(): int
    {
        $total = $this->passed + $this->failed;
        echo "\n" . str_repeat('-', 66) . "\n";
        if ($this->failed === 0) {
            echo "\033[32m" . sprintf('ALL PASSED: %d/%d assertions', $this->passed, $total) . "\033[0m\n";
        } else {
            echo "\033[31m" . sprintf('FAILURES: %d failed, %d passed, %d total', $this->failed, $this->passed, $total) . "\033[0m\n";
        }
        echo str_repeat('-', 66) . "\n";

        if ($this->failed > 0) {
            echo "\nFailing tests:\n";
            foreach ($this->results as [$ok, $suite, $desc, $detail]) {
                if (!$ok) echo "  - [$suite] $desc" . ($detail !== '' ? " -> $detail" : '') . "\n";
            }
        }
        return $this->failed === 0 ? 0 : 1;
    }
}

/** The server-side export protection password, to prove it never ends up inside a file. */
function exportPasswordForTests(): string
{
    require_once dirname(__DIR__) . '/config/config.php';
    require_once dirname(__DIR__) . '/includes/pdf_document.php';
    return exportProtectionPassword();
}
