$subject = 'CN=526C7EA1-4915-42CE-9B37-DBCB87BF45E5'
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest($subject, $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$bc = New-Object System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension($false, $false, 0, $true)
$req.CertificateExtensions.Add($bc)
$ku = New-Object System.Security.Cryptography.X509Certificates.X509KeyUsageExtension([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true)
$req.CertificateExtensions.Add($ku)
$eku = New-Object System.Security.Cryptography.X509Certificates.OidCollection
$oid = New-Object System.Security.Cryptography.X509Certificates.Oid('1.3.6.1.5.5.7.3.3')
[void]$eku.Add($oid)
$ekuExt = New-Object System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension($eku, $false)
$req.CertificateExtensions.Add($ekuExt)
$cert = $req.CreateSelfSigned([DateTimeOffset]::Now.AddDays(-1), [DateTimeOffset]::Now.AddYears(3))
[System.IO.File]::WriteAllBytes('D:\work\KoeNote\build\dev-cert.cer', $cert.Export('Cert'))
[System.IO.File]::WriteAllBytes('D:\work\KoeNote\build\dev-cert.pfx', $cert.Export('Pfx', 'koenote-dev'))
Write-Output ('thumbprint=' + $cert.Thumbprint + ' extcount=' + $cert.Extensions.Count)
foreach ($e in $cert.Extensions) { Write-Output ('ext: ' + $e.Oid.Value) }
$rsa.Dispose()
