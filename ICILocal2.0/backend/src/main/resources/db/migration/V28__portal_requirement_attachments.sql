CREATE TABLE portal_requirement_attachments (
    application_id bigint NOT NULL,
    requirement_code varchar(30) NOT NULL,
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
    created_by bigint REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT current_timestamp,
    PRIMARY KEY (application_id, requirement_code),
    FOREIGN KEY (application_id, requirement_code)
        REFERENCES application_requirements (application_id, requirement_code) ON DELETE CASCADE
);
