"""User-bound Windows DPAPI for local persisted secrets."""
import base64
import ctypes
from ctypes import wintypes

PREFIX = "dpapi:v1:"


class _Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def _transform(value, encrypt):
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    operation = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    operation.argtypes = [ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.POINTER(_Blob),
                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_Blob)]
    operation.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    buf = ctypes.create_string_buffer(value)
    source = _Blob(len(value), ctypes.cast(buf, ctypes.c_void_p))
    dest = _Blob()
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(dest)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(dest.data, dest.size)
    finally:
        kernel.LocalFree(dest.data)


def protect(value):
    return PREFIX + base64.b64encode(_transform(value.encode(), True)).decode("ascii")


def unprotect(value):
    return _transform(base64.b64decode(value[len(PREFIX):], validate=True), False).decode()
