"""
Storage Service for English Life LMS.

Provides a clean abstraction for object storage with Backblaze B2 (S3-compatible)
and graceful local/database fallbacks.

Key guarantees:
1. Bucket remains private.
2. Credentials and secrets are never exposed, logged, or sent to frontend.
3. Operations are executed in a thread pool via asyncio.to_thread to avoid blocking FastAPI.
4. B2 upload must succeed before database metadata is created.
5. In production with STORAGE_BACKEND=b2, failures raise StorageError and never silently write binaries to database.
"""
import asyncio
import logging
from pathlib import Path
from typing import Optional, Tuple

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.core.config import settings

logger = logging.getLogger("app.services.storage")


class StorageError(Exception):
    """Base exception for storage operations."""
    pass


class StorageService:
    def __init__(self):
        self._backend = (settings.STORAGE_BACKEND or "b2").lower().strip()
        self._bucket_name = (settings.B2_BUCKET_NAME or "").strip()
        self._endpoint_url = settings.B2_ENDPOINT
        self._key_id = settings.B2_KEY_ID
        self._application_key = settings.B2_APPLICATION_KEY
        self._s3_client = None

    @property
    def backend(self) -> str:
        import os
        return (os.getenv("STORAGE_BACKEND") or self._backend or "b2").lower().strip()

    @property
    def bucket_name(self) -> str:
        import os
        configured = (
            os.getenv("B2_BUCKET_NAME") or
            os.getenv("B2_BUCKET") or
            os.getenv("BACKBLAZE_BUCKET") or
            os.getenv("BACKBLAZE_BUCKET_NAME") or
            os.getenv("AWS_BUCKET_NAME") or
            self._bucket_name or
            "english-life-files"
        ).strip()
        if not configured or "r2" in configured.lower():
            return "english-life-files"
        return configured

    @property
    def endpoint_url(self) -> str:
        import os
        endpoint = (
            os.getenv("B2_ENDPOINT") or
            os.getenv("B2_ENDPOINT_URL") or
            os.getenv("BACKBLAZE_ENDPOINT") or
            os.getenv("BACKBLAZE_ENDPOINT_URL") or
            os.getenv("S3_ENDPOINT_URL") or
            self._endpoint_url or
            "https://s3.us-east-005.backblazeb2.com"
        ).strip().rstrip("/")
        if endpoint and not endpoint.startswith("http"):
            endpoint = f"https://{endpoint}"
        return endpoint

    @property
    def key_id(self) -> str:
        import os
        return (
            os.getenv("B2_KEY_ID") or
            os.getenv("B2_APPLICATION_KEY_ID") or
            os.getenv("B2_APP_KEY_ID") or
            os.getenv("BACKBLAZE_KEY_ID") or
            os.getenv("BACKBLAZE_APPLICATION_KEY_ID") or
            os.getenv("AWS_ACCESS_KEY_ID") or
            self._key_id or
            settings.B2_KEY_ID or
            ""
        ).strip()

    @property
    def application_key(self) -> str:
        import os
        return (
            os.getenv("B2_APPLICATION_KEY") or
            os.getenv("B2_APPLICATION_KEY_SECRET") or
            os.getenv("B2_APP_KEY") or
            os.getenv("B2_SECRET_ACCESS_KEY") or
            os.getenv("BACKBLAZE_APPLICATION_KEY") or
            os.getenv("BACKBLAZE_SECRET_KEY") or
            os.getenv("AWS_SECRET_ACCESS_KEY") or
            self._application_key or
            settings.B2_APPLICATION_KEY or
            ""
        ).strip()

    @property
    def region_name(self) -> str:
        import os
        return (
            os.getenv("B2_REGION") or
            os.getenv("AWS_REGION") or
            os.getenv("BACKBLAZE_REGION") or
            getattr(settings, "B2_REGION", "us-east-005") or
            "us-east-005"
        ).strip()

    def get_s3_client(self):
        """Returns configured boto3 S3 client for Backblaze B2."""
        key = self.key_id
        app_key = self.application_key
        if not key or not app_key:
            raise StorageError(
                "Backblaze B2 credentials (B2_KEY_ID / B2_APPLICATION_KEY) are not configured."
            )
        if self._s3_client is None:
            try:
                import os
                endpoint = (
                    os.getenv("B2_ENDPOINT_URL") or
                    os.getenv("ENDPOINT_URL") or
                    os.getenv("B2_ENDPOINT") or
                    os.getenv("BACKBLAZE_ENDPOINT_URL") or
                    os.getenv("BACKBLAZE_ENDPOINT") or
                    self.endpoint_url or
                    "https://s3.us-east-005.backblazeb2.com"
                ).strip().rstrip("/")
                if not endpoint.startswith("http"):
                    endpoint = f"https://{endpoint}"

                region = self.region_name

                boto_config = Config(
                    signature_version="s3v4",
                    s3={"addressing_style": "virtual"},
                    retries={"max_attempts": 3, "mode": "standard"},
                    connect_timeout=15,
                    read_timeout=30,
                )
                self._s3_client = boto3.client(
                    "s3",
                    endpoint_url=endpoint,
                    aws_access_key_id=key,
                    aws_secret_access_key=app_key,
                    region_name=region,
                    config=boto_config,
                )
            except Exception as e:
                logger.error("Failed to initialize S3/B2 client: %s", type(e).__name__)
                raise StorageError(f"Storage client initialization error: {type(e).__name__}") from e
        return self._s3_client

    def _get_s3_client(self):
        return self.get_s3_client()

    def _sync_upload(self, object_key: str, data: bytes, content_type: Optional[str] = None) -> str:
        norm_key = object_key.replace("\\", "/").lstrip("/")
        extra_args = {
            "ServerSideEncryption": "AES256",
        }
        if content_type:
            extra_args["ContentType"] = content_type

        client = self.get_s3_client()
        try:
            client.put_object(
                Bucket=self.bucket_name,
                Key=norm_key,
                Body=data,
                **extra_args,
            )
            return norm_key
        except ClientError as ce:
            # Some B2 buckets reject ServerSideEncryption=AES256 headers; retry without SSE
            if "ServerSideEncryption" in extra_args:
                try:
                    fallback_args = {k: v for k, v in extra_args.items() if k != "ServerSideEncryption"}
                    client.put_object(
                        Bucket=self.bucket_name,
                        Key=norm_key,
                        Body=data,
                        **fallback_args,
                    )
                    return norm_key
                except Exception:
                    pass
            msg = str(ce)
            if self.application_key and self.application_key in msg:
                msg = msg.replace(self.application_key, "[REDACTED]")
            if self.key_id and self.key_id in msg:
                msg = msg.replace(self.key_id, "[REDACTED]")
            logger.error("B2 upload failed for key '%s': %s (%s)", norm_key, type(ce).__name__, msg)
            raise StorageError(f"Upload to storage failed: {type(ce).__name__} - {msg}") from ce
        except Exception as e:
            msg = str(e)
            # Redact any accidental secret substring if present
            if self.application_key and self.application_key in msg:
                msg = msg.replace(self.application_key, "[REDACTED]")
            if self.key_id and self.key_id in msg:
                msg = msg.replace(self.key_id, "[REDACTED]")
            logger.error("B2 upload failed for key '%s': %s (%s)", norm_key, type(e).__name__, msg)
            raise StorageError(f"Upload to storage failed: {type(e).__name__} - {msg}") from e

    def _sync_download(self, object_key: str) -> Tuple[bytes, Optional[str]]:
        norm_key = object_key.replace("\\", "/").lstrip("/")
        client = self._get_s3_client()
        try:
            response = client.get_object(
                Bucket=self.bucket_name,
                Key=norm_key,
            )
            content_type = response.get("ContentType")
            data = response["Body"].read()
            return data, content_type
        except ClientError as e:
            error_code = e.response.get("Error", {}).get("Code")
            if error_code in ("404", "NoSuchKey"):
                raise StorageError(f"Object not found in storage: {norm_key}") from e
            logger.error("B2 download error for key '%s': %s", norm_key, error_code)
            raise StorageError(f"Storage download error: {error_code}") from e
        except Exception as e:
            logger.error("Unexpected B2 download error for key '%s': %s", norm_key, type(e).__name__)
            raise StorageError(f"Unexpected storage download error: {type(e).__name__}") from e

    def _sync_delete(self, object_key: str) -> bool:
        norm_key = object_key.replace("\\", "/").lstrip("/")
        client = self._get_s3_client()
        try:
            client.delete_object(
                Bucket=self.bucket_name,
                Key=norm_key,
            )
            return True
        except Exception as e:
            logger.error("B2 delete error for key '%s': %s", norm_key, type(e).__name__)
            raise StorageError(f"Storage delete error: {type(e).__name__}") from e

    def _sync_exists(self, object_key: str) -> bool:
        norm_key = object_key.replace("\\", "/").lstrip("/")
        client = self._get_s3_client()
        try:
            client.head_object(Bucket=self.bucket_name, Key=norm_key)
            return True
        except ClientError as e:
            error_code = e.response.get("Error", {}).get("Code")
            if error_code in ("404", "NoSuchKey"):
                return False
            logger.warning("B2 head_object error for key '%s': %s", norm_key, error_code)
            return False
        except Exception:
            return False

    @property
    def is_configured(self) -> bool:
        """Check if cloud storage credentials and endpoint are present."""
        return bool(self.key_id and self.application_key and self.endpoint_url)

    async def upload_file(self, object_key: str, data: bytes, content_type: Optional[str] = None) -> str:
        """Asynchronously upload file data to B2 with retry."""
        if not self.is_configured:
            raise StorageError("Backblaze B2 credentials (B2_KEY_ID / B2_APPLICATION_KEY) are not configured.")
        last_err = None
        for attempt in range(3):
            try:
                return await asyncio.to_thread(self._sync_upload, object_key, data, content_type)
            except Exception as e:
                last_err = e
                logger.warning("B2 upload attempt %d failed for key '%s': %s", attempt + 1, object_key, e)
                if attempt < 2:
                    await asyncio.sleep(0.5 * (attempt + 1))
        raise last_err

    async def safe_upload_file(self, object_key: str, data: bytes, content_type: Optional[str] = None) -> bool:
        """
        Attempts to upload to B2. If credentials are missing or network error occurs,
        returns False safely without raising an exception.
        """
        if not self.is_configured:
            return False
        try:
            await self.upload_file(object_key, data, content_type)
            return True
        except Exception as e:
            logger.warning("B2 upload failed for key '%s': %s. Falling back to local storage.", object_key, e)
            return False

    async def download_file(self, object_key: str) -> Tuple[bytes, Optional[str]]:
        """Asynchronously download file data from B2."""
        return await asyncio.to_thread(self._sync_download, object_key)

    async def delete_file(self, object_key: str) -> bool:
        """Asynchronously delete an object from B2."""
        return await asyncio.to_thread(self._sync_delete, object_key)

    async def file_exists(self, object_key: str) -> bool:
        """Asynchronously check if an object exists in B2."""
        return await asyncio.to_thread(self._sync_exists, object_key)

    def _sync_generate_presigned_url(
        self,
        object_key: str,
        expires_in: int = 3600,
        content_type: Optional[str] = None,
        inline: bool = True,
    ) -> str:
        norm_key = object_key.replace("\\", "/").lstrip("/")
        client = self.get_s3_client()
        params: dict = {"Bucket": self.bucket_name, "Key": norm_key}
        if inline:
            params["ResponseContentDisposition"] = "inline"
        if content_type and content_type != "application/octet-stream":
            params["ResponseContentType"] = content_type
        try:
            return client.generate_presigned_url(
                "get_object",
                Params=params,
                ExpiresIn=expires_in,
            )
        except Exception as e:
            logger.error("B2 presigned URL generation failed for key '%s': %s", norm_key, e)
            raise StorageError(f"Failed to generate presigned URL: {e}") from e

    async def generate_presigned_url(
        self,
        object_key: str,
        expires_in: int = 3600,
        content_type: Optional[str] = None,
        inline: bool = True,
    ) -> str:
        """Generates a presigned GET URL for a private B2 object with inline rendering headers."""
        return await asyncio.to_thread(
            self._sync_generate_presigned_url, object_key, expires_in, content_type, inline
        )

    def generate_presigned_upload_url(
        self, object_name: str, content_type: str = "application/octet-stream", expires_in: int = 3600
    ) -> str:
        """Generates a presigned PUT URL for direct client upload to Backblaze B2."""
        norm_key = object_name.replace("\\", "/").lstrip("/")
        client = self.get_s3_client()
        try:
            return client.generate_presigned_url(
                "put_object",
                Params={
                    "Bucket": self.bucket_name,
                    "Key": norm_key,
                    "ContentType": content_type,
                },
                ExpiresIn=expires_in,
            )
        except Exception as e:
            logger.error("B2 presigned PUT URL generation failed for key '%s': %s", norm_key, e)
            raise StorageError(f"Failed to generate presigned upload URL: {e}") from e

    async def get_presigned_upload_url(
        self, object_name: str, content_type: str = "application/octet-stream", expires_in: int = 3600
    ) -> str:
        """Asynchronously generates a presigned PUT URL for direct client upload."""
        return await asyncio.to_thread(self.generate_presigned_upload_url, object_name, content_type, expires_in)

    def get_public_url(self, object_name: str) -> str:
        """Builds a public or direct download URL pointing to the B2 object."""
        norm_key = object_name.replace("\\", "/").lstrip("/")
        endpoint = self.endpoint_url.rstrip("/")
        if f"/{self.bucket_name}" in endpoint:
            return f"{endpoint}/{norm_key}"
        return f"{endpoint}/{self.bucket_name}/{norm_key}"


_storage_service: Optional[StorageService] = None


def get_storage_service() -> StorageService:
    global _storage_service
    if _storage_service is None:
        _storage_service = StorageService()
    return _storage_service
