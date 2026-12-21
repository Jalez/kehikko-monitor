Feature: Monitor footer

  @UC-MONITOR-9
  Scenario: I check live traffic
    When I check live traffic
    Then the footer includes the rate and Clear
