class ProcessingCancelled(Exception):
    """Raised when a user cancels a document processing job."""


def check_cancelled(callback):
    if callback is not None:
        callback()
