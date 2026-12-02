use std::{
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr::null_mut,
};

use windows_sys::Win32::{
    Foundation::{
        CERT_E_UNTRUSTEDROOT, LocalFree, TRUST_E_BAD_DIGEST, TRUST_E_EXPLICIT_DISTRUST,
        TRUST_E_NOSIGNATURE,
    },
    Security::{
        AccessCheck,
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        DACL_SECURITY_INFORMATION, DuplicateToken, GENERIC_MAPPING, GROUP_SECURITY_INFORMATION,
        OWNER_SECURITY_INFORMATION, PRIVILEGE_SET, SecurityImpersonation, TOKEN_DUPLICATE,
        TOKEN_QUERY,
        WinTrust::{
            WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO,
            WTD_CACHE_ONLY_URL_RETRIEVAL, WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_NONE,
            WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY, WTD_UI_NONE,
            WinVerifyTrust,
        },
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ALL_ACCESS, FILE_ATTRIBUTE_ARCHIVE,
        FILE_ATTRIBUTE_COMPRESSED, FILE_ATTRIBUTE_ENCRYPTED, FILE_ATTRIBUTE_HIDDEN,
        FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_ATTRIBUTE_SPARSE_FILE, FILE_ATTRIBUTE_SYSTEM, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ,
        FILE_GENERIC_WRITE, FILE_READ_DATA, FILE_WRITE_DATA, GetFileInformationByHandle,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

pub(super) fn file_facts(
    file: &cap_std::fs::File,
) -> Option<[(&'static str, serde_json::Value); 6]> {
    use serde_json::json;
    use windows_sys::Win32::Foundation::FILETIME;

    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return None;
    }
    let flags = [
        (FILE_ATTRIBUTE_ARCHIVE, "archive"),
        (FILE_ATTRIBUTE_COMPRESSED, "compressed"),
        (FILE_ATTRIBUTE_ENCRYPTED, "encrypted"),
        (FILE_ATTRIBUTE_HIDDEN, "hidden"),
        (FILE_ATTRIBUTE_OFFLINE, "offline"),
        (FILE_ATTRIBUTE_READONLY, "read-only"),
        (FILE_ATTRIBUTE_REPARSE_POINT, "reparse point"),
        (FILE_ATTRIBUTE_SPARSE_FILE, "sparse"),
        (FILE_ATTRIBUTE_SYSTEM, "system"),
    ];
    let attributes: Vec<_> = flags
        .into_iter()
        .filter_map(|(mask, name)| (info.dwFileAttributes & mask != 0).then_some(name))
        .collect();
    let unix_ms = |time: FILETIME| {
        let ticks = (i64::from(time.dwHighDateTime) << 32) | i64::from(time.dwLowDateTime);
        (ticks != 0).then(|| (ticks - 116_444_736_000_000_000) / 10_000)
    };
    Some([
        (
            "Inspected file identity",
            json!(format!(
                "{:08x}:{:08x}{:08x}",
                info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
            )),
        ),
        ("Inspected file hard links", json!(info.nNumberOfLinks)),
        ("Inspected file attributes", json!(attributes)),
        (
            "Inspected file created (Unix ms)",
            json!(unix_ms(info.ftCreationTime)),
        ),
        (
            "Inspected file accessed (Unix ms)",
            json!(unix_ms(info.ftLastAccessTime)),
        ),
        (
            "Inspected file written (Unix ms)",
            json!(unix_ms(info.ftLastWriteTime)),
        ),
    ])
}

pub(super) fn access(file: &cap_std::fs::File, readonly: bool) -> Option<&'static str> {
    let mut token = null_mut();
    // AccessCheck requires an impersonation token. Duplicate the process token for this query.
    let token = unsafe {
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY | TOKEN_DUPLICATE,
            &mut token,
        ) == 0
        {
            return None;
        }
        OwnedHandle::from_raw_handle(token)
    };
    let mut client = null_mut();
    let client = unsafe {
        if DuplicateToken(token.as_raw_handle(), SecurityImpersonation, &mut client) == 0 {
            return None;
        }
        OwnedHandle::from_raw_handle(client)
    };
    let mut descriptor = null_mut();
    let result = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor,
        )
    };
    if result != 0 || descriptor.is_null() {
        return None;
    }
    let mapping = GENERIC_MAPPING {
        GenericRead: FILE_GENERIC_READ,
        GenericWrite: FILE_GENERIC_WRITE,
        GenericExecute: FILE_GENERIC_EXECUTE,
        GenericAll: FILE_ALL_ACCESS,
    };
    let allowed = |mask| {
        let mut privileges = PRIVILEGE_SET::default();
        let mut size = size_of::<PRIVILEGE_SET>() as u32;
        let mut granted = 0;
        let mut status = 0;
        let success = unsafe {
            AccessCheck(
                descriptor,
                client.as_raw_handle(),
                mask,
                &mapping,
                &mut privileges,
                &mut size,
                &mut granted,
                &mut status,
            )
        };
        (success != 0).then_some(status != 0)
    };
    let read = allowed(FILE_READ_DATA);
    let write = if readonly {
        Some(false)
    } else {
        allowed(FILE_WRITE_DATA)
    };
    // The descriptor is allocated by GetSecurityInfo and stays valid through both queries.
    unsafe { LocalFree(descriptor) };
    Some(match (read?, write?) {
        (true, true) => "Read / write",
        (true, false) => "Read",
        (false, true) => "Write",
        (false, false) => "No read or write access",
    })
}

pub(super) fn authenticode(path: &Path) -> String {
    let filename: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: filename.as_ptr(),
        ..WINTRUST_FILE_INFO::default()
    };
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE,
        ..WINTRUST_DATA::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // Windows verifies the copied file as data. The path and union target outlive both calls.
    let status = unsafe {
        WinVerifyTrust(
            null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        )
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    unsafe {
        WinVerifyTrust(
            null_mut(),
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        )
    };
    match status {
        0 => "Verified offline".into(),
        TRUST_E_NOSIGNATURE => "No embedded Authenticode signature".into(),
        TRUST_E_BAD_DIGEST => "Invalid file digest".into(),
        CERT_E_UNTRUSTEDROOT | TRUST_E_EXPLICIT_DISTRUST => "Signer is not trusted".into(),
        status => format!("Could not verify offline (0x{:08X})", status as u32),
    }
}
