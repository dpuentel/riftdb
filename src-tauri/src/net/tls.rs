use std::io::BufReader;
use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error as RustlsError, RootCertStore, SignatureScheme};
use secrecy::ExposeSecret;

use crate::error::{RiftError, RiftResult};
use crate::models::{TlsConfig, TlsMode};
use crate::secrets::SecretBundle;

/// Custom verifier used only for `TlsMode::Prefer` and `TlsMode::Require`
/// where encryption is desired without strict CA chain verification.
#[derive(Debug)]
struct AcceptAnyServerCert {
    supported: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for AcceptAnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        verify_tls12_signature(message, cert, dss, &self.supported)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        verify_tls13_signature(message, cert, dss, &self.supported)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.supported.supported_schemes()
    }
}

pub fn parse_pem_certs_from_bytes(pem: &[u8]) -> RiftResult<Vec<CertificateDer<'static>>> {
    let mut reader = BufReader::new(pem);
    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| RiftError::Validation(format!("Invalid PEM certificate chain: {e}")))?;

    if certs.is_empty() {
        return Err(RiftError::Validation(
            "PEM file did not contain any valid X.509 certificates.".to_string(),
        ));
    }
    Ok(certs)
}

pub fn parse_private_key_from_bytes(pem: &[u8]) -> RiftResult<PrivateKeyDer<'static>> {
    let mut reader = BufReader::new(pem);
    rustls_pemfile::private_key(&mut reader)
        .map_err(|e| RiftError::Validation(format!("Invalid PEM private key: {e}")))?
        .ok_or_else(|| {
            RiftError::Validation("PEM payload did not contain a valid private key.".to_string())
        })
}

pub fn build_tls_client_config(
    tls: &TlsConfig,
    secrets: Option<&SecretBundle>,
) -> RiftResult<Option<Arc<ClientConfig>>> {
    if tls.mode == TlsMode::Disable {
        return Ok(None);
    }

    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let supported = provider.signature_verification_algorithms;

    let mut root_store = RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    if let Some(ref ca_path) = tls.ca_cert_path {
        let trimmed = ca_path.trim();
        if !trimmed.is_empty() {
            let ca_bytes = std::fs::read(trimmed).map_err(|e| {
                RiftError::Validation(format!("Failed reading CA certificate '{trimmed}': {e}"))
            })?;
            for cert in parse_pem_certs_from_bytes(&ca_bytes)? {
                root_store.add(cert).map_err(|e| {
                    RiftError::Validation(format!("Failed adding CA certificate: {e}"))
                })?;
            }
        }
    }

    let builder = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| RiftError::Internal(format!("TLS protocol init failed: {e}")))?;

    let client_auth_pair = match tls
        .client_cert_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(cert_path) => {
            let cert_bytes = std::fs::read(cert_path).map_err(|e| {
                RiftError::Validation(format!(
                    "Failed reading client certificate '{cert_path}': {e}"
                ))
            })?;
            let cert_chain = parse_pem_certs_from_bytes(&cert_bytes)?;
            let key_pem = secrets
                .and_then(|s| s.tls_client_key.as_ref())
                .ok_or_else(|| {
                    RiftError::Validation(
                        "mTLS client certificate requires a TLS client private key.".to_string(),
                    )
                })?;
            let key = parse_private_key_from_bytes(key_pem.expose_secret().as_bytes())?;
            Some((cert_chain, key))
        }
        None => None,
    };

    let config = match tls.mode {
        TlsMode::Disable => return Ok(None),
        TlsMode::Prefer | TlsMode::Require => {
            let builder = builder
                .dangerous()
                .with_custom_certificate_verifier(Arc::new(AcceptAnyServerCert { supported }));
            match client_auth_pair {
                Some((certs, key)) => builder
                    .with_client_auth_cert(certs, key)
                    .map_err(|e| RiftError::Validation(format!("Invalid mTLS identity: {e}")))?,
                None => builder.with_no_client_auth(),
            }
        }
        TlsMode::VerifyCa | TlsMode::VerifyFull => {
            let builder = builder.with_root_certificates(root_store);
            match client_auth_pair {
                Some((certs, key)) => builder
                    .with_client_auth_cert(certs, key)
                    .map_err(|e| RiftError::Validation(format!("Invalid mTLS identity: {e}")))?,
                None => builder.with_no_client_auth(),
            }
        }
    };

    Ok(Some(Arc::new(config)))
}

pub fn build_tokio_tls_connector(
    tls: &TlsConfig,
    secrets: Option<&SecretBundle>,
) -> RiftResult<Option<tokio_rustls::TlsConnector>> {
    Ok(build_tls_client_config(tls, secrets)?.map(tokio_rustls::TlsConnector::from))
}
