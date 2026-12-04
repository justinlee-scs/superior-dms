from marshal import version

from fastapi import APIRouter, UploadFile, File, Form, Depends, HTTPException, status
from sqlalchemy.orm import Session
from uuid import UUID, uuid4
from fastapi.responses import StreamingResponse
import io
import mimetypes
import json
import tempfile
import zipfile
from datetime import datetime, timezone, date, timedelta
from pathlib import Path
import os
import html

from PIL import Image, UnidentifiedImageError

from app.db.session import get_db
from app.auth.deps import get_current_user
from app.db.models.user import User
from app.db.models.documents import Document
from app.db.models.document_versions import DocumentVersion
from app.db.models.enums import ProcessingStatus

from app.services.rbac.permission_checker import require_permission
from app.services.rbac.access_resolver import resolve_permissions
from app.services.rbac.policy import Permissions

from app.db.repositories.documents import (
    add_document_version_tags,
    create_document,
    create_document_version,
    get_document_by_hash,
    get_document_by_id,
    list_documents,
    list_upcoming_due_payments,
    remove_document_version_tags,
    replace_document_version_tags,
    update_document_name,
    update_document_type,
    set_document_type as set_document_type_repo,
    clear_document_type as clear_document_type_repo,
    update_document_workflow,
    delete_document_version as delete_document_version_repo,
    get_document_version,
    get_document_version_by_id,
    list_document_versions,
    set_current_document_version,
    delete_document as delete_document_repo,
    list_existing_tags,
    load_document_version_bytes,
    _user_passes_security_clearance,
)
from app.db.repositories.tags import (
    create_tag_pool_entry,
    delete_tag_pool_entry,
    list_tag_pool,
    list_tag_catalog,
    create_document_type,
    delete_document_type,
)

from app.schemas.documents import (
    BulkDownloadRequest,
    DocumentResponse,
    DocumentRenameRequest,
    DocumentTypeUpdate,
    DueDateUpdateRequest,
    DuePaymentItem,
    PaymentStatusUpdateRequest,
    WorkflowUpdateRequest,
    WorkflowUpdateResponse,
    WorkspaceUpdateRequest,
    WorkspaceUpdateResponse,
)
from app.schemas.document_versions import (
    DocumentVersionResponse,
    DocumentVersionListItem,
    SetCurrentVersionResponse,
)
from app.schemas.tags import (
    DocumentVersionTagsResponse,
    ProjectMoveRequest,
    ProjectMoveResponse,
    TagPoolCreateRequest,
    TagPoolCreateResponse,
    TagPoolDeleteResponse,
    TagPoolResponse,
    TagUpdateRequest,
)
from app.services.extraction.tags import normalize_tag
from app.services.extraction.office import (
    OFFICE_EXTENSIONS,
    is_valid_office_file,
    extract_text_from_office_file,
)
from app.storage.backends import build_object_storage_from_env
from app.services.training_feedback import capture_feedback_event

from app.workers.processor import enqueue_document_processing

# from app.services.labelstudio.client import LabelStudioClient, LabelStudioConfig


router = APIRouter(prefix="/documents", tags=["documents"])

ALLOWED_FILE_EXTENSIONS = {
    ".pdf",
    *OFFICE_EXTENSIONS,
    ".png",
    ".jpg",
    ".jpeg",
    ".tif",
    ".tiff",
    ".bmp",
    ".gif",
    ".webp",
}


def _validate_supported_upload(file: UploadFile, file_bytes: bytes) -> None:
    """Handle validate supported upload.

    Parameters:
        file (type=UploadFile): Uploaded file object provided by the request.
        file_bytes (type=bytes): Raw file content used for validation or processing.
    """
    filename = file.filename or ""
    suffix = Path(filename).suffix.lower()

    if suffix not in ALLOWED_FILE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported file type: '{suffix or 'unknown'}'",
        )

    if suffix == ".pdf":
        if not file_bytes.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="File extension is .pdf but file content is not a valid PDF header",
            )
        return

    if suffix in OFFICE_EXTENSIONS:
        if not is_valid_office_file(file_bytes, filename):
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="Unsupported or invalid Office file",
            )
        return

    try:
        Image.open(io.BytesIO(file_bytes)).verify()
    except (UnidentifiedImageError, OSError):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Unsupported or invalid image file",
        )


def _unique_zip_entry_name(raw_name: str, fallback: str, used_names: set[str]) -> str:
    """Return a safe, unique filename for a ZIP entry."""
    base_name = Path(raw_name or fallback).name or fallback
    stem = Path(base_name).stem or fallback
    suffix = Path(base_name).suffix
    candidate = base_name
    index = 2

    while candidate in used_names:
        candidate = f"{stem} ({index}){suffix}"
        index += 1

    used_names.add(candidate)
    return candidate


def _object_storage_enabled() -> bool:
    return os.getenv("OBJECT_STORAGE_ENABLED", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }


def _office_preview_response(filename: str, content: bytes) -> StreamingResponse:
    extracted_text = extract_text_from_office_file(content, filename)
    escaped_title = html.escape(filename or "document")
    escaped_text = html.escape(extracted_text)
    html_content = f"""<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8">
    <title>{escaped_title}</title>
    <style>
      body {{
        font-family: Arial, sans-serif;
        margin: 20px;
        line-height: 1.6;
        color: #333;
      }}
      .preview-header {{
        border-bottom: 2px solid #ddd;
        padding-bottom: 10px;
        margin-bottom: 20px;
      }}
      .preview-content {{
        white-space: pre-wrap;
        word-wrap: break-word;
        background-color: #f5f5f5;
        padding: 15px;
        border-radius: 5px;
      }}
    </style>
  </head>
  <body>
    <div class="preview-header">
      <h2>Preview: {escaped_title}</h2>
    </div>
    <div class="preview-content">{escaped_text}</div>
  </body>
</html>
"""
    return StreamingResponse(
        io.BytesIO(html_content.encode("utf-8")),
        media_type="text/html",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/upload",
    response_model=DocumentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_document(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    # _=Depends(require_role("editor")),
    _=Depends(require_permission(Permissions.DOCUMENT_UPLOAD)),
):
    """Asynchronously handle upload document.

    Parameters:
        file (type=UploadFile, default=File(...)): Uploaded file object provided by the request.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_UPLOAD))): Dependency-injection placeholder argument required by FastAPI.
    """
    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    _validate_supported_upload(file, file_bytes)

    storage_ref = None
    if _object_storage_enabled():
        try:
            storage = build_object_storage_from_env()
            object_key = f"documents/{uuid4()}/{file.filename or 'upload.bin'}"
            storage_ref = storage.put_bytes(
                bucket=os.getenv("OBJECT_STORAGE_BUCKET", "dms"),
                key=object_key,
                data=file_bytes,
                content_type=file.content_type or "application/octet-stream",
            )
        except Exception as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to store file in object storage: {exc}",
            ) from exc

    from app.services.hash import compute_content_hash

    content_hash = compute_content_hash(file_bytes)

    try:
        existing = get_document_by_hash(db=db, content_hash=content_hash)
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Document with identical content already exists",
            )

        document = create_document(
            db=db,
            filename=file.filename,
            content_hash=content_hash,
            uploaded_by_user_id=current_user.id,
            commit=False,
        )

        version = create_document_version(
            db=db,
            document_id=document.id,
            file_bytes=None if storage_ref else file_bytes,
            created_by_user_id=current_user.id,
            set_as_current=True,
            storage_bucket=storage_ref.bucket if storage_ref else None,
            storage_key=storage_ref.key if storage_ref else None,
            storage_etag=storage_ref.etag if storage_ref else None,
            storage_size_bytes=storage_ref.size_bytes if storage_ref else None,
            content_hash=content_hash,
            commit=False,
        )

        db.commit()

        enqueue_document_processing(version.id)
    except Exception:
        db.rollback()
        raise

    return DocumentResponse(
        id=document.id,
        filename=document.filename,
        author=current_user.full_name or current_user.username,
        status=version.processing_status,
        document_type=document.document_type,
        document_type_tag_id=document.document_type_tag_id,
        confidence=(version.ocr_meta or {}).get("confidence"),
        created_at=document.created_at,
        current_version_id=version.id,
        tags=version.document.label_tags or [],
        due_date=document.due_date,
        size_bytes=version.storage_size_bytes,
        page_count=version.page_count,
        workflow_notes=document.workflow_notes,
        in_workspace=bool(document.in_workspace),
    )


@router.get("/", response_model=list[DocumentResponse])
def get_documents(
    q: str | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    # _=Depends(require_role("viewer")), #what if we comment out the viewing thing real quick one time
    _=Depends(require_permission(Permissions.DOCUMENT_READ)),
):
    """Return documents.

    Parameters:
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    rows = list_documents(db=db, query=q, current_user=current_user)

    return [
        DocumentResponse(
            id=doc.id,
            filename=doc.filename,
            author=uploader_username or "System",
            status=processing_status,
            document_type=doc.document_type or CLASSIFICATION,
            document_type_tag_id=doc.document_type_tag_id,
            confidence=confidence,
            corrected_at=corrected_at,
            created_at=doc.created_at,
            current_version_id=doc.current_version_id,
            version_count=version_count or 1,
            current_version_number=current_version_number or 1,
            tags=tags or [],
            due_date=due_date,
            size_bytes=size_bytes,
            page_count=page_count,
            workflow_notes=workflow_notes,
            in_workspace=bool(doc.in_workspace),
        )
        for doc, processing_status, CLASSIFICATION, confidence, tags, due_date, page_count, size_bytes, workflow_notes, uploader_username, version_count, corrected_at, current_version_number in rows
    ]


@router.get("/tag-pool", response_model=TagPoolResponse)
def get_tag_pool(
    q: str | None = None,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_READ)),
):
    """Return tag pool.

    Parameters:
        q (type=str | None, default=None): Function argument used by this operation.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    pool = set(list_tag_pool(db=db, query=q))
    # Include tags already present on document versions as part of selectable pool.
    pool.update(list_existing_tags(db=db))
    return TagPoolResponse(tags=sorted(pool))


@router.get("/tag-catalog")
def get_tag_catalog(db: Session = Depends(get_db), _=Depends(require_permission(Permissions.DOCUMENT_TAG_READ))):
    return [{"id": str(tag.id), "name": tag.name, "kind": tag.kind} for tag in list_tag_catalog(db)]


@router.post("/tag-catalog/document-types", status_code=status.HTTP_201_CREATED)
def create_document_type_option(
    payload: TagPoolCreateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TYPE_CREATE)),
):
    try:
        tag = create_document_type(db, name=payload.tag)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"id": str(tag.id), "name": tag.name, "kind": tag.kind}


@router.delete("/tag-catalog/document-types/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_document_type_option(
    tag_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TYPE_DELETE)),
):
    try:
        deleted = delete_document_type(db, tag_id=tag_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Document type not found")


@router.post(
    "/tag-pool",
    response_model=TagPoolCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_tag_pool(
    payload: TagPoolCreateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Create tag pool.

    Parameters:
        payload (type=TagPoolCreateRequest): Request payload containing client-provided input values.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT))): Dependency-injection placeholder argument required by FastAPI.
    """
    try:
        created = create_tag_pool_entry(db=db, tag=payload.tag)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return TagPoolCreateResponse(tag=created)


@router.delete("/tag-pool/{tag_name}", response_model=TagPoolDeleteResponse)
def delete_tag_pool(
    tag_name: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete tag from tag pool."""
    permissions = resolve_permissions(db, current_user)
    if (
        Permissions.DOCUMENT_TAG_DELETE not in permissions
        and Permissions.DOCUMENT_TAG_EDIT not in permissions
    ):
        raise HTTPException(status_code=403, detail="Permission denied")
    if not delete_tag_pool_entry(db=db, tag=tag_name):
        raise HTTPException(status_code=404, detail="Tag not found in pool")
    return TagPoolDeleteResponse(tag=normalize_tag(tag_name))


@router.get("/upcoming-due-payments", response_model=list[DuePaymentItem])
def get_upcoming_due_payments(
    days_ahead: int = 30,
    limit: int | None = None,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_DUE_PAYMENTS)),
):
    """Return upcoming due payments for incoming invoices."""
    if days_ahead < 0:
        raise HTTPException(status_code=400, detail="days_ahead must be >= 0")
    if limit is not None and limit <= 0:
        raise HTTPException(status_code=400, detail="limit must be > 0")

    start = date.today()
    end = start + timedelta(days=days_ahead)

    rows = list_upcoming_due_payments(
        db=db,
        start_date=start,
        end_date=end,
        limit=min(limit, 200) if limit is not None else None,
    )

    return [
        DuePaymentItem(
            document_id=doc.id,
            version_id=version.id,
            filename=doc.filename,
            due_date=version.document.due_date,
        )
        for doc, version in rows
        if doc.due_date is not None
    ]


@router.patch("/{document_id}/payment-status")
def update_payment_status(
    document_id: UUID,
    payload: PaymentStatusUpdateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_DUE_PAYMENTS)),
):
    """Mark an invoice paid or restore it to upcoming payments."""
    document = get_document_by_id(db=db, document_id=document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    labels = set(document.label_tags or [])
    if payload.paid:
        labels.add("paid")
        if document.paid_at is None:
            document.paid_at = datetime.now(timezone.utc)
    else:
        labels.discard("paid")
        document.paid_at = None
    document.label_tags = sorted(labels)
    db.commit()
    return {"document_id": document_id, "paid": "paid" in (document.label_tags or [])}


@router.patch("/{document_id}/versions/{version_id}/due-date")
def update_document_version_due_date(
    document_id: UUID,
    version_id: UUID,
    payload: DueDateUpdateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Update the due date in the document's canonical and extracted data."""
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    document = version.document
    document.due_date = payload.due_date
    document_data = dict(document.data or {})
    document_data["due_date"] = payload.due_date.isoformat() if payload.due_date else None
    document.data = document_data
    extraction = dict(version.extraction or {})
    extraction["due_date"] = payload.due_date.isoformat() if payload.due_date else None
    version.extraction = extraction
    db.commit()

    return {
        "due_date": payload.due_date.isoformat() if payload.due_date else None,
        "tags": document.label_tags or [],
    }


@router.patch("/{document_id}/due-date")
def update_document_due_date(
    document_id: UUID,
    payload: DueDateUpdateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Update due date by document ID, syncing the active version if present."""
    document = get_document_by_id(db=db, document_id=document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    document.due_date = payload.due_date
    document_data = dict(document.data or {})
    document_data["due_date"] = payload.due_date.isoformat() if payload.due_date else None
    document.data = document_data

    version = (
        db.get(DocumentVersion, document.current_version_id)
        if document.current_version_id else None
    )
    if version and version.document_id == document.id:
        extraction = dict(version.extraction or {})
        extraction["due_date"] = payload.due_date.isoformat() if payload.due_date else None
        version.extraction = extraction
    db.commit()
    return {
        "due_date": payload.due_date.isoformat() if payload.due_date else None,
        "tags": document.label_tags or [],
    }


@router.post("/bulk-download")
def bulk_download_documents(
    payload: BulkDownloadRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_DOWNLOAD)),
):
    """Download current versions of multiple documents as a single ZIP archive."""
    unique_ids: list[UUID] = []
    seen_ids: set[UUID] = set()
    for document_id in payload.document_ids:
        if document_id not in seen_ids:
            seen_ids.add(document_id)
            unique_ids.append(document_id)

    items: list[tuple[str, bytes]] = []
    for document_id in unique_ids:
        document = get_document_by_id(db=db, document_id=document_id)
        if not document:
            raise HTTPException(
                status_code=404, detail=f"Document not found: {document_id}"
            )

        version = get_document_version(db=db, document_id=document_id)
        if not version:
            raise HTTPException(
                status_code=404, detail=f"File not found for document: {document_id}"
            )
        content = load_document_version_bytes(db=db, version_id=version.id)
        items.append((document.filename or str(document_id), content))

    archive_file = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024, mode="w+b")
    used_names: set[str] = set()
    with zipfile.ZipFile(
        archive_file, mode="w", compression=zipfile.ZIP_DEFLATED
    ) as zip_file:
        for index, (filename, content) in enumerate(items, start=1):
            entry_name = _unique_zip_entry_name(
                raw_name=filename,
                fallback=f"document-{index}.bin",
                used_names=used_names,
            )
            zip_file.writestr(entry_name, content)

    archive_file.seek(0)

    def iter_archive():
        try:
            while True:
                chunk = archive_file.read(1024 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            archive_file.close()

    archive_name = (
        f"documents-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}.zip"
    )
    return StreamingResponse(
        iter_archive(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{archive_name}"'},
    )


@router.get("/{document_id}", response_model=DocumentResponse)
def get_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    # _=Depends(require_role("viewer")),
    _=Depends(require_permission(Permissions.DOCUMENT_READ)),
):
    """Return document.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    current_version = get_document_version(db=db, document_id=document_id)
    if not _user_passes_security_clearance(
        current_user, current_version.document.label_tags if current_version else []
    ):
        raise HTTPException(status_code=403, detail="Insufficient clearance")
    versions = list_document_versions(db=db, document_id=document_id)
    current_version_number = None
    if current_version:
        for index, version in enumerate(versions):
            if version.id == current_version.id:
                current_version_number = index + 1
                break

    return DocumentResponse(
        id=document.id,
        filename=document.filename,
        author=(
            (document.uploaded_by_user.full_name or document.uploaded_by_user.username)
            if document.uploaded_by_user
            else "System"
        ),
        status=current_version.processing_status if current_version else None,
        document_type=document.document_type,
        document_type_tag_id=document.document_type_tag_id,
        confidence=(current_version.ocr_meta or {}).get("confidence") if current_version else None,
        created_at=document.created_at,
        current_version_id=document.current_version_id,
        version_count=len(versions) or 1,
        current_version_number=current_version_number or 1,
        tags=(current_version.document.label_tags if current_version else []) or [],
        due_date=document.due_date,
        size_bytes=current_version.storage_size_bytes if current_version else None,
        page_count=current_version.page_count if current_version else None,
        workflow_notes=document.workflow_notes,
        in_workspace=bool(document.in_workspace),
    )


@router.patch("/{document_id}/type", response_model=DocumentResponse)
def set_document_type(
    document_id: UUID,
    payload: DocumentTypeUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    # _=Depends(require_role("editor")),
    _=Depends(require_permission(Permissions.DOCUMENT_UPDATE)),
):
    """Set document type.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        payload (type=DocumentTypeUpdate): Request payload containing client-provided input values.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_UPDATE))): Dependency-injection placeholder argument required by FastAPI.
    """
    current_version = get_document_version(db=db, document_id=document_id)
    old_document_type = (
        current_version.document.document_type if current_version else None
    )

    try:
        if payload.tag_id:
            document = set_document_type_repo(db, document_id, payload.tag_id)
        elif payload.document_type:
            document = update_document_type(db, document_id, payload.document_type)
        else:
            document = clear_document_type_repo(db, document_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    current_version = get_document_version(db=db, document_id=document_id)
    versions = list_document_versions(db=db, document_id=document_id)

    try:
        capture_feedback_event(
            db=db,
            document_id=document.id,
            document_version_id=current_version.id if current_version else None,
            edited_by_user_id=current_user.id,
            event_type="document_type_set",
            predicted_tags=current_version.document.label_tags if current_version else [],
            final_tags=current_version.document.label_tags if current_version else [],
            predicted_document_type=old_document_type,
            final_document_type=document.document_type,
            extracted_text_snapshot=(
                current_version.extracted_text if current_version else None
            ),
            model_confidence=(current_version.ocr_meta or {}).get("confidence") if current_version else None,
            model_version=(
                (current_version.ocr_meta or {}).get("model_version") if current_version else None
            ),
        )
    except Exception:
        pass

    return DocumentResponse(
        id=document.id,
        filename=document.filename,
        author=(
            (document.uploaded_by_user.full_name or document.uploaded_by_user.username)
            if document.uploaded_by_user
            else "System"
        ),
        status=current_version.processing_status if current_version else None,
        document_type=document.document_type,
        document_type_tag_id=document.document_type_tag_id,
        confidence=(current_version.ocr_meta or {}).get("confidence") if current_version else None,
        created_at=document.created_at,
        current_version_id=document.current_version_id,
        version_count=len(versions) or 1,
        tags=(current_version.document.label_tags if current_version else []) or [],
        due_date=document.due_date,
        size_bytes=current_version.storage_size_bytes if current_version else None,
        page_count=current_version.page_count if current_version else None,
        workflow_notes=document.workflow_notes,
        in_workspace=bool(document.in_workspace),
    )


@router.patch("/{document_id}/workflow", response_model=WorkflowUpdateResponse)
def set_document_workflow(
    document_id: UUID,
    payload: WorkflowUpdateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.WORKFLOW_ASSIGN)),
):
    if payload.status == ProcessingStatus.processing:
        raise HTTPException(
            status_code=400,
            detail="Workflow status must be failed, uploaded, needs review, or reviewed",
        )
    version = update_document_workflow(
        db=db,
        document_id=document_id,
        status=payload.status,
        notes=payload.notes,
    )
    if not version:
        raise HTTPException(status_code=404, detail="Document not found")
    return WorkflowUpdateResponse(
        document_id=document_id,
        version_id=version.id,
        status=version.processing_status,
        notes=version.document.workflow_notes,
    )


@router.get("/{document_id}/output", response_model=DocumentVersionResponse)
def get_document_output(
    document_id: UUID,
    db: Session = Depends(get_db),
    # _=Depends(require_role("viewer")),
    _=Depends(require_permission(Permissions.DOCUMENT_READ)),
):
    """Return document output.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version(db=db, document_id=document_id)
    if not version:
        raise HTTPException(status_code=404, detail="No processed version available")
    return DocumentVersionResponse(
        id=version.id,
        document_id=version.document_id,
        processing_status=version.processing_status,
        extracted_text=version.extracted_text,
        classification=version.document.document_type,
        confidence=(version.ocr_meta or {}).get("confidence"),
        ocr_raw_confidence=(version.ocr_meta or {}).get("raw_confidence"),
        ocr_engine=(version.ocr_meta or {}).get("engine"),
        ocr_model_version=(version.ocr_meta or {}).get("model_version"),
        ocr_latency_ms=(version.ocr_meta or {}).get("latency_ms"),
        tags=version.document.label_tags or [],
        layout_json=(version.ocr_meta or {}).get("layout"),
        created_at=version.created_at,
        due_date=version.document.due_date,
        page_count=version.page_count,
    )


@router.delete("/{document_id}", status_code=204)
def delete_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    # _=Depends(require_role("admin")),
    _=Depends(require_permission(Permissions.DOCUMENT_DELETE)),
):
    """Delete document.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_DELETE))): Dependency-injection placeholder argument required by FastAPI.
    """
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    delete_document_repo(db=db, document_id=document_id)


@router.get("/{document_id}/download")
def download_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    # _=Depends(require_role("viewer")),
    _=Depends(require_permission(Permissions.DOCUMENT_DOWNLOAD)),
):
    """Handle download document.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_DOWNLOAD))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version(db=db, document_id=document_id)
    if not version:
        raise HTTPException(status_code=404, detail="File not found")

    content = load_document_version_bytes(db=db, version_id=version.id)
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{version.document.filename}"'
        },
    )


@router.get("/{document_id}/preview")
def preview_document(
    document_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_PREVIEW)),
):
    """Handle preview document.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_PREVIEW))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version(db=db, document_id=document_id)
    if not version:
        raise HTTPException(status_code=404, detail="File not found")

    filename = version.document.filename
    content = load_document_version_bytes(db=db, version_id=version.id)

    # Handle Office files by extracting text for preview
    if filename.lower().endswith(tuple(OFFICE_EXTENSIONS)):
        try:
            return _office_preview_response(filename, content)
        except Exception:
            # If extraction fails, fall through to binary download behavior
            pass

    mime_type, _ = mimetypes.guess_type(filename)
    # force common previewable types
    if not mime_type:
        if filename.lower().endswith(".pdf"):
            mime_type = "application/pdf"
        elif filename.lower().endswith(".png"):
            mime_type = "image/png"
        elif filename.lower().endswith(".jpg") or filename.lower().endswith(".jpeg"):
            mime_type = "image/jpeg"
        else:
            mime_type = "application/octet-stream"

    return StreamingResponse(
        io.BytesIO(content),
        media_type=mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Content-Length": str(len(content)),
            "Cache-Control": "no-store",
        },
    )


@router.get("/{document_id}/versions", response_model=list[DocumentVersionListItem])
def get_document_versions(
    document_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_READ)),
):
    """Return document versions.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_VERSION_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    versions = list_document_versions(db=db, document_id=document_id)
    return [
        DocumentVersionListItem(
            id=version.id,
            document_id=version.document_id,
            version_number=index + 1,
            is_current=document.current_version_id == version.id,
            processing_status=version.processing_status,
            classification=version.document.document_type,
            confidence=(version.ocr_meta or {}).get("confidence"),
            ocr_engine=(version.ocr_meta or {}).get("engine"),
            ocr_model_version=(version.ocr_meta or {}).get("model_version"),
            tags=version.document.label_tags or [],
            created_at=version.created_at,
            author=(
                (version.created_by_user.full_name or version.created_by_user.username)
                if version.created_by_user
                else (
                    (
                        document.uploaded_by_user.full_name
                        or document.uploaded_by_user.username
                    )
                    if document.uploaded_by_user
                    else "System"
                )
            ),
            size_bytes=version.storage_size_bytes
            or (len(version.content) if version.content else 0),
            due_date=version.document.due_date,
            page_count=version.page_count,
        )
        for index, version in enumerate(versions)
    ]


@router.post(
    "/{document_id}/versions",
    response_model=DocumentVersionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_new_document_version(
    document_id: UUID,
    file: UploadFile = File(...),
    layout_json: str | None = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_CREATE)),
):
    """Create new document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        file (type=UploadFile, default=File(...)): Uploaded file object provided by the request.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        current_user (type=User, default=Depends(get_current_user)): Authenticated user context for attribution.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_VERSION_CREATE))): Dependency-injection placeholder argument required by FastAPI.
    """
    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    _validate_supported_upload(file, file_bytes)

    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    storage_ref = None
    if _object_storage_enabled():
        try:
            storage = build_object_storage_from_env()
            object_key = f"documents/{uuid4()}/{file.filename or 'upload.bin'}"
            storage_ref = storage.put_bytes(
                bucket=os.getenv("OBJECT_STORAGE_BUCKET", "dms"),
                key=object_key,
                data=file_bytes,
                content_type=file.content_type or "application/octet-stream",
            )
        except Exception as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to store file in object storage: {exc}",
            ) from exc

    from app.services.hash import compute_content_hash
    version_content_hash = compute_content_hash(file_bytes)

    try:
        parsed_layout_json = None
        if layout_json:
            try:
                parsed_layout_json = json.loads(layout_json)
            except json.JSONDecodeError as exc:
                raise HTTPException(
                    status_code=400,
                    detail="layout_json must be valid JSON",
                ) from exc

        version = create_document_version(
            db=db,
            document_id=document_id,
            file_bytes=None if storage_ref else file_bytes,
            created_by_user_id=current_user.id,
            set_as_current=True,
            storage_bucket=storage_ref.bucket if storage_ref else None,
            storage_key=storage_ref.key if storage_ref else None,
            storage_etag=storage_ref.etag if storage_ref else None,
            storage_size_bytes=storage_ref.size_bytes if storage_ref else None,
            layout_json=parsed_layout_json,
            content_hash=version_content_hash,
            commit=False,
        )

        if file.filename and not document.filename:
            document.filename = file.filename

        db.flush()

        db.commit()
        enqueue_document_processing(version.id)
        return version

    except Exception:
        db.rollback()
        raise


@router.post(
    "/{document_id}/versions/{version_id}/set-current",
    response_model=SetCurrentVersionResponse,
)
def set_current_version(
    document_id: UUID,
    version_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_SET_CURRENT)),
):
    """Set current version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_VERSION_SET_CURRENT))): Dependency-injection placeholder argument required by FastAPI.
    """
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document.id:
        raise HTTPException(status_code=404, detail="Document version not found")

    set_current_document_version(db=db, document=document, version=version)
    return SetCurrentVersionResponse(
        status="ok",
        document_id=document.id,
        current_version_id=version.id,
    )


@router.get("/{document_id}/versions/{version_id}/download")
def download_document_version(
    document_id: UUID,
    version_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_DOWNLOAD)),
):
    """Handle download document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_VERSION_DOWNLOAD))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="File version not found")

    content = load_document_version_bytes(db=db, version_id=version.id)
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{version.document.filename}"'
        },
    )


@router.get("/{document_id}/versions/{version_id}/preview")
def preview_document_version(
    document_id: UUID,
    version_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_PREVIEW)),
):
    """Handle preview document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_VERSION_PREVIEW))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="File version not found")

    filename = version.document.filename
    mime_type, _ = mimetypes.guess_type(filename)
    mime_type = mime_type or "application/octet-stream"

    content = load_document_version_bytes(db=db, version_id=version.id)

    if filename.lower().endswith(tuple(OFFICE_EXTENSIONS)):
        try:
            return _office_preview_response(filename, content)
        except Exception:
            pass

    return StreamingResponse(
        io.BytesIO(content),
        media_type=mime_type,
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.delete("/{document_id}/versions/{version_id}", status_code=204)
def delete_document_version(
    document_id: UUID,
    version_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_VERSION_DELETE)),
):
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    if version.storage_key:
        try:
            storage = build_object_storage_from_env()
            storage.delete(
                bucket=version.storage_bucket
                or os.getenv("OBJECT_STORAGE_BUCKET", "dms"),
                key=version.storage_key,
            )
        except Exception:
            # Delete DB record even if object is already gone/unreachable.
            pass

    try:
        delete_document_version_repo(db=db, document=document, version=version)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/{document_id}/versions/{version_id}/tags",
    response_model=DocumentVersionTagsResponse,
)
def get_document_version_tags(
    document_id: UUID,
    version_id: UUID,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_READ)),
):
    """Return document version tags.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_READ))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    return DocumentVersionTagsResponse(
        document_id=document_id,
        version_id=version_id,
        tags=version.document.label_tags or [],
    )


@router.put(
    "/{document_id}/versions/{version_id}/tags",
    response_model=DocumentVersionTagsResponse,
)
def replace_tags_on_document_version(
    document_id: UUID,
    version_id: UUID,
    payload: TagUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Handle replace tags on document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        payload (type=TagUpdateRequest): Request payload containing client-provided input values.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    old_tags = list(version.document.label_tags or [])
    tags = replace_document_version_tags(db=db, version=version, tags=payload.tags)
    try:
        capture_feedback_event(
            db=db,
            document_id=document_id,
            document_version_id=version.id,
            edited_by_user_id=current_user.id,
            event_type="tags_replace",
            predicted_tags=old_tags,
            final_tags=tags,
            predicted_document_type=version.document.document_type,
            final_document_type=version.document.document_type,
            extracted_text_snapshot=version.extracted_text,
            model_confidence=(version.ocr_meta or {}).get("confidence"),
            model_version=(version.ocr_meta or {}).get("model_version"),
        )
    except Exception:
        pass
    return DocumentVersionTagsResponse(
        document_id=document_id,
        version_id=version_id,
        tags=tags,
    )


@router.post(
    "/{document_id}/versions/{version_id}/tags/add",
    response_model=DocumentVersionTagsResponse,
)
def add_tags_to_document_version(
    document_id: UUID,
    version_id: UUID,
    payload: TagUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Add tags to document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        payload (type=TagUpdateRequest): Request payload containing client-provided input values.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    old_tags = list(version.document.label_tags or [])
    tags = add_document_version_tags(db=db, version=version, tags=payload.tags)
    try:
        capture_feedback_event(
            db=db,
            document_id=document_id,
            document_version_id=version.id,
            edited_by_user_id=current_user.id,
            event_type="tags_add",
            predicted_tags=old_tags,
            final_tags=tags,
            predicted_document_type=version.document.document_type,
            final_document_type=version.document.document_type,
            extracted_text_snapshot=version.extracted_text,
            model_confidence=(version.ocr_meta or {}).get("confidence"),
            model_version=(version.ocr_meta or {}).get("model_version"),
        )
    except Exception:
        pass
    return DocumentVersionTagsResponse(
        document_id=document_id,
        version_id=version_id,
        tags=tags,
    )


@router.post(
    "/{document_id}/versions/{version_id}/tags/remove",
    response_model=DocumentVersionTagsResponse,
)
def remove_tags_from_document_version(
    document_id: UUID,
    version_id: UUID,
    payload: TagUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT)),
):
    """Remove tags from document version.

    Parameters:
        document_id (type=UUID): Identifier used to locate the target record.
        version_id (type=UUID): Identifier used to locate the target record.
        payload (type=TagUpdateRequest): Request payload containing client-provided input values.
        db (type=Session, default=Depends(get_db)): Database session used for persistence operations.
        _ (default=Depends(require_permission(Permissions.DOCUMENT_TAG_EDIT))): Dependency-injection placeholder argument required by FastAPI.
    """
    version = get_document_version_by_id(db=db, version_id=version_id)
    if not version or version.document_id != document_id:
        raise HTTPException(status_code=404, detail="Document version not found")

    old_tags = list(version.document.label_tags or [])
    tags = remove_document_version_tags(db=db, version=version, tags=payload.tags)
    try:
        capture_feedback_event(
            db=db,
            document_id=document_id,
            document_version_id=version.id,
            edited_by_user_id=current_user.id,
            event_type="tags_remove",
            predicted_tags=old_tags,
            final_tags=tags,
            predicted_document_type=version.document.document_type,
            final_document_type=version.document.document_type,
            extracted_text_snapshot=version.extracted_text,
            model_confidence=(version.ocr_meta or {}).get("confidence"),
            model_version=(version.ocr_meta or {}).get("model_version"),
        )
    except Exception:
        pass
    return DocumentVersionTagsResponse(
        document_id=document_id,
        version_id=version_id,
        tags=tags,
    )


@router.patch(
    "/{document_id}/project",
    response_model=ProjectMoveResponse,
)
def move_document_project(
    document_id: UUID,
    payload: ProjectMoveRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_PROJECT_MOVE)),
):
    document = get_document_by_id(db=db, document_id=document_id)
    if not document or not document.current_version_id:
        raise HTTPException(status_code=404, detail="Document not found")

    version = get_document_version_by_id(db=db, version_id=document.current_version_id)
    if not version:
        raise HTTPException(status_code=404, detail="Document version not found")

    project_name = payload.project_name.strip()
    if not project_name:
        raise HTTPException(status_code=400, detail="project_name is required")

    normalized = normalize_tag(project_name)
    if not normalized:
        raise HTTPException(status_code=400, detail="Invalid project_name")

    project_tag = (
        normalized if normalized.startswith("project:") else f"project:{normalized}"
    )

    existing_tags = list(version.document.label_tags or [])
    next_tags = [tag for tag in existing_tags if not tag.startswith("project:")]
    next_tags.append(project_tag)

    tags = replace_document_version_tags(db=db, version=version, tags=next_tags)
    try:
        create_tag_pool_entry(db=db, tag=project_tag)
    except ValueError:
        pass

    return ProjectMoveResponse(
        document_id=document_id,
        version_id=version.id,
        project_tag=project_tag,
        tags=tags,
    )


@router.patch("/{document_id}/name", response_model=DocumentResponse)
def rename_document(
    document_id: UUID,
    payload: DocumentRenameRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_UPDATE)),
):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="name must not be empty")

    document = update_document_name(db=db, document_id=document_id, name=name)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    current_version = get_document_version(db=db, document_id=document_id)
    versions = list_document_versions(db=db, document_id=document_id)

    return DocumentResponse(
        id=document.id,
        filename=document.filename,
        author=(
            (document.uploaded_by_user.full_name or document.uploaded_by_user.username)
            if document.uploaded_by_user
            else "System"
        ),
        status=current_version.processing_status if current_version else None,
        document_type=document.document_type,
        document_type_tag_id=document.document_type_tag_id,
        confidence=(current_version.ocr_meta or {}).get("confidence") if current_version else None,
        created_at=document.created_at,
        current_version_id=document.current_version_id,
        version_count=len(versions) or 1,
        tags=(current_version.document.label_tags if current_version else []) or [],
        due_date=document.due_date,
        size_bytes=current_version.storage_size_bytes if current_version else None,
        page_count=current_version.page_count if current_version else None,
        workflow_notes=document.workflow_notes,
        in_workspace=bool(document.in_workspace),
    )


@router.put("/{document_id}/workspace", response_model=WorkspaceUpdateResponse)
def update_document_workspace(
    document_id: UUID,
    payload: WorkspaceUpdateRequest,
    db: Session = Depends(get_db),
    _=Depends(require_permission(Permissions.DOCUMENT_UPDATE)),
):
    document = get_document_by_id(db=db, document_id=document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")

    document.in_workspace = payload.in_workspace
    db.commit()
    db.refresh(document)

    return WorkspaceUpdateResponse(
        id=document.id,
        in_workspace=document.in_workspace,
    )
