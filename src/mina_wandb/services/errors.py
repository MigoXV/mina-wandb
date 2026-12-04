class ServiceError(Exception):
    pass


class InvalidInput(ServiceError):
    pass


class NotFound(ServiceError):
    pass


class AccessDenied(ServiceError):
    pass


class PayloadTooLarge(ServiceError):
    pass


class UnsupportedOperation(ServiceError):
    pass


class Conflict(ServiceError, ValueError):
    pass
