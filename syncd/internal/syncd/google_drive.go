package syncd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

type driveUser struct{ DisplayName, EmailAddress string }

func (user driveUser) name() string {
	if user.DisplayName != "" {
		return user.DisplayName
	}
	return user.EmailAddress
}

type driveFile struct {
	ID, Name, MimeType, WebViewLink, DriveID string
	ModifiedTime                             time.Time
	Size                                     json.Number
	Trashed                                  bool
	Owners                                   []driveUser
	LastModifyingUser                        driveUser
}

const driveFields = "id,name,mimeType,webViewLink,driveId,trashed,modifiedTime,size,owners(displayName,emailAddress),lastModifyingUser(displayName,emailAddress)"

func (api *googleAPI) drive(ctx context.Context, cursor *Cursor, position *googlePosition, emit Emitter) error {
	query := url.Values{"supportsAllDrives": {"true"}, "pageSize": {"10"}}
	if !cursor.personal {
		query.Set("includeItemsFromAllDrives", "true")
	}
	if position.Page != "" {
		query.Set("pageToken", position.Page)
	}
	if cursor.Lane == backfill {
		query.Set("q", "trashed=false")
		query.Set("corpora", "user")
		if !cursor.personal {
			query.Set("corpora", "allDrives")
		}
		query.Set("fields", "nextPageToken,incompleteSearch,files("+driveFields+")")
		var result struct {
			Files            []driveFile
			NextPageToken    string
			IncompleteSearch bool
		}
		if err := api.read(ctx, "files", query, &result); err != nil {
			return err
		}
		if result.IncompleteSearch {
			return errGoogleResponse
		}
		position.Page = result.NextPageToken
		for _, file := range result.Files {
			if file.ID == "" {
				return errGoogleResponse
			}
			if err := api.driveChange(ctx, cursor, file.ID, &file, emit); err != nil {
				return err
			}
		}
		return nil
	}
	if position.Page == "" {
		query.Set("pageToken", position.Token)
	}
	query.Set("includeRemoved", "true")
	query.Set("fields", "nextPageToken,newStartPageToken,changes(fileId,removed,changeType)")
	var result struct {
		Changes []struct {
			FileID, ChangeType string
			Removed            bool
		}
		NextPageToken, NewStartPageToken string
	}
	if err := api.read(ctx, "changes", query, &result); err != nil {
		return err
	}
	position.Page = result.NextPageToken
	if position.Page == "" {
		if result.NewStartPageToken == "" {
			return errGoogleResponse
		}
		position.Token = result.NewStartPageToken
	}
	for _, change := range result.Changes {
		if change.ChangeType == "drive" {
			continue
		}
		if change.FileID == "" {
			return errGoogleResponse
		}
		if change.Removed {
			if err := emit.Delete(change.FileID); err != nil {
				return err
			}
		} else if err := api.driveChange(ctx, cursor, change.FileID, nil, emit); err != nil {
			return err
		}
	}
	return nil
}

func (api *googleAPI) driveChange(ctx context.Context, cursor *Cursor, id string, file *driveFile, emit Emitter) error {
	path := "files/" + url.PathEscape(id)
	var err error
	if file == nil {
		file = &driveFile{}
		err = api.read(ctx, path, url.Values{"supportsAllDrives": {"true"}, "fields": {driveFields}}, file)
		if err == nil && file.ID != id {
			return errGoogleResponse
		}
	}
	if err == nil && file.Trashed {
		return emit.Delete(id)
	}
	var body string
	if err == nil {
		body, err = api.driveText(ctx, path, *file)
	}
	var workspace bool
	var emails []string
	if err == nil {
		workspace = !cursor.personal && file.DriveID != ""
		if !workspace {
			workspace, emails, err = api.drivePermissions(ctx, path)
		}
	}
	var vendor *VendorError
	switch {
	case errors.Is(err, errDriveUnsupported):
		cursor.google.skipped++
		if cursor.Lane == incremental {
			return emit.Delete(id)
		}
		return nil
	case errors.Is(err, errDriveAccessLost) || (errors.As(err, &vendor) && vendor.Status == 404):
		return emit.Delete(id)
	case err != nil:
		return err
	}
	doc := RawDoc{ExternalID: id, Title: file.Name, Body: body, URL: file.WebViewLink, UpdatedAt: file.ModifiedTime, Author: file.LastModifyingUser.name()}
	if len(file.Owners) > 0 && file.Owners[0].name() != "" {
		doc.Author = file.Owners[0].name()
	}
	if workspace {
		doc.Visibility = "workspace"
	} else {
		doc.Visibility = "acl"
		if cursor.google.emails == nil {
			cursor.google.emails = make(map[string][]string)
		}
		cursor.google.emails[id] = emails
	}
	return emit.Upsert(doc)
}

func (api *googleAPI) driveText(ctx context.Context, path string, file driveFile) (string, error) {
	limit := int64(10 << 20)
	query := url.Values{}
	switch file.MimeType {
	case "application/vnd.google-apps.document", "application/vnd.google-apps.presentation":
		path += "/export"
		query.Set("mimeType", "text/plain")
	case "application/vnd.google-apps.spreadsheet":
		path += "/export"
		query.Set("mimeType", "text/csv")
		limit = 200 << 10
	default:
		limit = 2 << 20
		size, _ := file.Size.Int64()
		name := strings.ToLower(file.Name)
		supported := strings.HasPrefix(file.MimeType, "text/") || file.MimeType == "application/json" ||
			file.MimeType == "application/markdown" || strings.HasSuffix(name, ".md") ||
			strings.HasSuffix(name, ".markdown") || strings.HasSuffix(name, ".json")
		if size > limit || !supported {
			return "", errDriveUnsupported
		}
		query = url.Values{"alt": {"media"}, "supportsAllDrives": {"true"}}
	}
	body, err := api.get(ctx, path, query)
	if err != nil {
		return "", err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return "", err
	}
	if int64(len(data)) > limit {
		if query.Get("mimeType") != "text/csv" {
			return "", errDriveUnsupported
		}
		for limit > 0 && !utf8.RuneStart(data[limit]) {
			limit--
		}
		data = data[:limit]
	}
	text := string(data)
	if !validText(text) {
		return "", errDriveUnsupported
	}
	return text, nil
}

func (api *googleAPI) drivePermissions(ctx context.Context, path string) (bool, []string, error) {
	query := url.Values{"supportsAllDrives": {"true"}, "fields": {"nextPageToken,permissions(type,emailAddress,deleted)"}}
	var emails []string
	for {
		var result struct {
			Permissions []struct {
				Type, EmailAddress string
				Deleted            bool
			}
			NextPageToken string
		}
		if err := api.read(ctx, path+"/permissions", query, &result); err != nil {
			return false, nil, err
		}
		for _, permission := range result.Permissions {
			if permission.Deleted {
				continue
			}
			switch permission.Type {
			case "anyone", "domain":
				return true, nil, nil
			case "user", "group":
				if permission.EmailAddress != "" {
					emails = append(emails, strings.ToLower(permission.EmailAddress))
				}
			}
		}
		if result.NextPageToken == "" {
			return false, emails, nil
		}
		if result.NextPageToken == query.Get("pageToken") {
			return false, nil, errGoogleResponse
		}
		query.Set("pageToken", result.NextPageToken)
	}
}
