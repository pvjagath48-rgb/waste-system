import unittest

import app as application


class ApplicationTests(unittest.TestCase):
    def setUp(self):
        application.app.config.update(TESTING=True)
        self.client = application.app.test_client()

    def test_homepage_serves_the_application(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Plastic collection, made simple", response.data)
        self.assertIn(b"request-form", response.data)

    def test_health_endpoint_reports_missing_supabase_configuration(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        self.assertIn("ok", response.get_json())

    def test_dashboard_requires_an_authenticated_session(self):
        response = self.client.get("/api/dashboard")
        self.assertEqual(response.status_code, 401)
        self.assertIn("error", response.get_json())

    def test_request_validation_rejects_out_of_range_quantities(self):
        with self.assertRaises(application.APIError):
            application._parse_quantity("100001", "Estimated quantity")

    def test_location_requires_valid_coordinate_pairs(self):
        with self.assertRaises(application.APIError):
            application._parse_location({"address": "123 Main Street", "latitude": 40})

    def test_registration_rejects_invalid_email_before_auth_request(self):
        response = self.client.post("/api/auth/register", json={
            "full_name": "Test Citizen",
            "email": "not-an-email",
            "password": "password123",
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn("valid email", response.get_json()["error"])


if __name__ == "__main__":
    unittest.main()
