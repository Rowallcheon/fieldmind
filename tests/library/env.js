process.env.PGHOST = process.env.PGHOST || '/var/tmp/pgtest-lib'; process.env.PGPORT = '54329';
process.env.SUPABASE_URL = 'http://127.0.0.1:54330'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.LIBRARY_TOKEN_SECRET = 'test-secret-test-secret-test-secret-12345';
process.env.R2_ENDPOINT = 'http://127.0.0.1:54331'; process.env.R2_BUCKET = 'proguide-lib';
process.env.R2_ACCESS_KEY_ID = 'TESTKEYID'; process.env.R2_SECRET_ACCESS_KEY = 'TESTSECRETTESTSECRET1234567890abcdef';
process.env.R2_ACCOUNT_ID = 'acct';
// 구글 드라이브 가져오기 시험용: 시험 때마다 새 서비스 계정 키를 만들고, 흉내 서버(fake-drive.js)가 공개키로 서명을 검증한다
const kp = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
process.env.TEST_GOOGLE_PUBKEY = kp.publicKey;
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'importer@test.iam.gserviceaccount.com', private_key: kp.privateKey, token_uri: 'http://127.0.0.1:54333/token' });
process.env.GOOGLE_DRIVE_API = 'http://127.0.0.1:54333/drive/v3';
