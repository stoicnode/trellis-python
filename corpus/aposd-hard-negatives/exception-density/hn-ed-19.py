"""Persistence for team membership."""

import psycopg
from psycopg import errors


class AlreadyMember(Exception):
    pass


class NoSuchTeam(Exception):
    pass


class StorageUnavailable(Exception):
    pass


UNIQUE_MEMBER = "memberships_team_user_key"


class Memberships:
    def __init__(self, pool):
        self._pool = pool

    def add(self, team_id, user_id, role="member"):
        try:
            with self._pool.connection() as conn:
                conn.execute(
                    "INSERT INTO memberships (team_id, user_id, role) VALUES (%s, %s, %s)",
                    (team_id, user_id, role),
                )
        except errors.UniqueViolation as error:
            if error.diag.constraint_name != UNIQUE_MEMBER:
                raise
            raise AlreadyMember(f"user {user_id} is already in team {team_id}") from error
        except errors.ForeignKeyViolation as error:
            raise NoSuchTeam(team_id) from error
        except psycopg.OperationalError as error:
            raise StorageUnavailable(str(error)) from error

    def members(self, team_id):
        try:
            with self._pool.connection() as conn:
                rows = conn.execute(
                    "SELECT user_id, role FROM memberships WHERE team_id = %s ORDER BY user_id",
                    (team_id,),
                ).fetchall()
        except psycopg.OperationalError as error:
            raise StorageUnavailable(str(error)) from error
        return dict(rows)
